
import './style.css';

const projectElement = document.getElementById('project');
const fileInput = document.getElementById('file');
const status = document.getElementById('status');

const projectIdInput = document.getElementById('project-id');
const loadByIdButton = document.getElementById('load-by-id');

const greenFlagButton = document.getElementById('green-flag');
const stopButton = document.getElementById('stop');
const recordButton = document.getElementById('record');

const downloadButton = document.getElementById('download-recording');

const averageFpsElement = document.getElementById('average-fps');
const averageDelayElement = document.getElementById('average-delay');

let scaffolding = null;
let loaded = false;
let loading = false;

// ========================================
// SB3内部処理の詳細計測
// ========================================

function installLoadProfiling() {
  const JSZip = window.Scaffolding?.JSZip;

  const profile = {
    zipLoadMs: 0,
    zipLoadCount: 0,

    projectJsonReadMs: 0,
    projectJsonReadCount: 0,

    assetReadMs: 0,
    assetReadCount: 0,

    otherEntryReadMs: 0,
    otherEntryReadCount: 0,

    jsonParseMs: 0,
    jsonParseCount: 0,
  };

  const restorers = [];

  function recordEntryRead(name, elapsed) {
    if (name === 'project.json') {
      profile.projectJsonReadMs += elapsed;
      profile.projectJsonReadCount++;
    } else if (/\.(svg|png|jpg|jpeg|gif|bmp|wav|mp3|ogg|flac)$/i.test(name)) {
      profile.assetReadMs += elapsed;
      profile.assetReadCount++;
    } else {
      profile.otherEntryReadMs += elapsed;
      profile.otherEntryReadCount++;
    }
  }

  // JSZipが利用できるか確認
  if (JSZip?.prototype) {
    const prototype = JSZip.prototype;

    // ZIPファイル全体の読み込み
    const originalLoadAsync = prototype.loadAsync;

    if (typeof originalLoadAsync === 'function') {
      prototype.loadAsync = function (...args) {
        const start = performance.now();

        let result;

        try {
          result = originalLoadAsync.apply(this, args);
        } catch (error) {
          profile.zipLoadMs += performance.now() - start;
          profile.zipLoadCount++;
          throw error;
        }

        if (result && typeof result.then === 'function') {
          return result.then(
            (value) => {
              profile.zipLoadMs += performance.now() - start;
              profile.zipLoadCount++;
              return value;
            },
            (error) => {
              profile.zipLoadMs += performance.now() - start;
              profile.zipLoadCount++;
              throw error;
            }
          );
        }

        profile.zipLoadMs += performance.now() - start;
        profile.zipLoadCount++;

        return result;
      };

      restorers.push(() => {
        prototype.loadAsync = originalLoadAsync;
      });
    }

    // ZIP内のファイル取得
    const originalFile = prototype.file;
    const patchedEntries = new WeakSet();

    if (typeof originalFile === 'function') {
      prototype.file = function (...args) {
        const entry = originalFile.apply(this, args);

        function patchEntry(item) {
          if (
            !item ||
            typeof item !== 'object' ||
            typeof item.async !== 'function' ||
            patchedEntries.has(item)
          ) {
            return item;
          }

          patchedEntries.add(item);

          const originalAsync = item.async;

          try {
            item.async = function (...asyncArgs) {
              const start = performance.now();

              let result;

              try {
                result = originalAsync.apply(this, asyncArgs);
              } catch (error) {
                recordEntryRead(
                  item.name || '',
                  performance.now() - start
                );
                throw error;
              }

              if (result && typeof result.then === 'function') {
                return result.then(
                  (value) => {
                    recordEntryRead(
                      item.name || '',
                      performance.now() - start
                    );
                    return value;
                  },
                  (error) => {
                    recordEntryRead(
                      item.name || '',
                      performance.now() - start
                    );
                    throw error;
                  }
                );
              }

              recordEntryRead(
                item.name || '',
                performance.now() - start
              );

              return result;
            };
          } catch (error) {
            console.warn('ZIP内ファイルの計測を設定できません:', error);
          }

          return item;
        }

        if (Array.isArray(entry)) {
          entry.forEach(patchEntry);
        } else {
          patchEntry(entry);
        }

        return entry;
      };

      restorers.push(() => {
        prototype.file = originalFile;
      });
    }
  } else {
    console.warn('Scaffolding.JSZipを取得できませんでした');
  }

  // JSON.parseの処理時間
  const originalJSONParse = JSON.parse;

  JSON.parse = function (...args) {
    const start = performance.now();

    try {
      return originalJSONParse.apply(this, args);
    } finally {
      profile.jsonParseMs += performance.now() - start;
      profile.jsonParseCount++;
    }
  };

  restorers.push(() => {
    JSON.parse = originalJSONParse;
  });

  let restored = false;

  return {
    profile,

    restore() {
      if (restored) return;

      restored = true;

      for (let i = restorers.length - 1; i >= 0; i--) {
        try {
          restorers[i]();
        } catch (error) {
          console.warn('計測処理の復元に失敗:', error);
        }
      }
    },
  };
}


// ========================================
// 録画
// ========================================

let mediaRecorder = null;
let recordingChunks = [];
let recordingBlob = null;
let recordingUrl = null;

// idle / armed / recording
let recordingState = 'idle';

let recordingStream = null;
let audioDestination = null;


// ========================================
// SB3読み込みエリア
// ========================================

const dropZone = document.createElement('div');

dropZone.id = 'drop-zone';

dropZone.innerHTML = `
  <div class="upload-icon">📂</div>
  <div class="upload-title">SB3ファイルを読み込む</div>
  <div class="upload-description">
    クリックして選択、またはここにドラッグ＆ドロップ
  </div>
`;

projectElement.appendChild(dropZone);

function showDropZone(show) {
  dropZone.style.display = show ? 'flex' : 'none';
}


// ========================================
// 操作ボタン
// ========================================

function updateControls() {
  greenFlagButton.disabled = !loaded || loading;
  stopButton.disabled = !loaded || loading;
  recordButton.disabled = !loaded || loading;

  loadByIdButton.disabled = loading;
  projectIdInput.disabled = loading;
  fileInput.disabled = loading;
}

function setLoading(value) {
  loading = value;
  updateControls();
}


// ========================================
// パフォーマンス測定（軽量化）
// ========================================

const fpsHistory = [];
const delayHistory = [];

let frameCount = 0;
let lastFpsTime = performance.now();
let expectedTimerTime = performance.now() + 250;

function resetMeasurements(now = performance.now()) {
  frameCount = 0;
  lastFpsTime = now;
  expectedTimerTime = now + 250;

  fpsHistory.length = 0;
  delayHistory.length = 0;

  averageFpsElement.textContent = '--';
  averageDelayElement.textContent = '-- ms';
}

function measureFPS(now) {
  if (!loaded || loading || document.hidden) {
    frameCount = 0;
    lastFpsTime = now;
    requestAnimationFrame(measureFPS);
    return;
  }

  frameCount++;

  const elapsed = now - lastFpsTime;

  if (elapsed >= 1000) {
    const fps = frameCount * 1000 / elapsed;

    fpsHistory.push({ time: now, value: fps });

    while (
      fpsHistory.length &&
      now - fpsHistory[0].time > 10000
    ) {
      fpsHistory.shift();
    }

    let total = 0;

    for (let i = 0; i < fpsHistory.length; i++) {
      total += fpsHistory[i].value;
    }

    averageFpsElement.textContent =
      (total / fpsHistory.length).toFixed(1);

    frameCount = 0;
    lastFpsTime = now;
  }

  requestAnimationFrame(measureFPS);
}

requestAnimationFrame(measureFPS);


// ========================================
// 応答遅延測定（軽量化）
// ========================================

function measureResponsiveness() {
  const now = performance.now();

  if (loaded && !loading && !document.hidden) {
    const delay = Math.max(0, now - expectedTimerTime);

    delayHistory.push({
      time: now,
      value: delay,
    });

    while (
      delayHistory.length &&
      now - delayHistory[0].time > 10000
    ) {
      delayHistory.shift();
    }

    let total = 0;

    for (let i = 0; i < delayHistory.length; i++) {
      total += delayHistory[i].value;
    }

    const average = delayHistory.length
      ? total / delayHistory.length
      : 0;

    averageDelayElement.textContent =
      `${average.toFixed(1)} ms`;
  }

  expectedTimerTime = now + 250;

  setTimeout(measureResponsiveness, 250);
}

measureResponsiveness();


// ========================================
// タブ切り替え時の測定補正
// ========================================

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    resetMeasurements();
  }
});


// ========================================
// 録画状態・ダウンロード
// ========================================

function updateRecordButton() {
  recordButton.classList.remove('recording', 'armed');

  if (recordingState === 'armed') {
    recordButton.textContent = '◉';
    recordButton.title = '録画待機中（クリックでキャンセル）';
    recordButton.classList.add('armed');
  } else if (recordingState === 'recording') {
    recordButton.textContent = '■';
    recordButton.title = '録画停止';
    recordButton.classList.add('recording');
  } else {
    recordButton.textContent = '●';
    recordButton.title = '録画待機';
  }
}

function clearOldRecording() {
  if (recordingUrl) {
    URL.revokeObjectURL(recordingUrl);
    recordingUrl = null;
  }

  recordingBlob = null;
  recordingChunks = [];
  downloadButton.hidden = true;
}

function armRecording() {
  if (!loaded || recordingState !== 'idle') return;

  clearOldRecording();

  recordingState = 'armed';
  updateRecordButton();

  status.textContent = '録画待機中。緑の旗を押すと録画を開始します。';
}

function cancelRecordingWait() {
  if (recordingState !== 'armed') return;

  recordingState = 'idle';
  updateRecordButton();

  status.textContent = '録画待機をキャンセルしました';
}


// ========================================
// 録画開始
// ========================================

async function startRecording() {
  if (!loaded || recordingState !== 'armed' || !scaffolding) return;

  const canvas = projectElement.querySelector('canvas');
  const audioEngine = scaffolding.audioEngine;

  if (!canvas || !canvas.captureStream) {
    status.textContent = '描画画面の録画に対応していません';
    recordingState = 'idle';
    updateRecordButton();
    return;
  }

  if (!audioEngine || !audioEngine.audioContext || !audioEngine.inputNode) {
    status.textContent = 'Scratch音声エンジンを取得できません';
    recordingState = 'idle';
    updateRecordButton();
    return;
  }

  try {
    // ブラウザの音声再生を有効化
    const audioContext = audioEngine.audioContext;

    if (audioContext.state === 'suspended') {
      await audioContext.resume();
    }

    // 映像ストリーム
    const videoStream = canvas.captureStream(30);

    // 音声録画用の出力先
    audioDestination = audioContext.createMediaStreamDestination();

    // Scratchのマスター音声を録画先にも分岐
    audioEngine.inputNode.connect(audioDestination);

    // 映像と音声を1つのストリームにまとめる
    recordingStream = new MediaStream([
      ...videoStream.getVideoTracks(),
      ...audioDestination.stream.getAudioTracks(),
    ]);

    const candidates = [
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
    ];

    const mimeType = candidates.find((type) =>
      MediaRecorder.isTypeSupported(type)
    );

    mediaRecorder = mimeType
      ? new MediaRecorder(recordingStream, { mimeType })
      : new MediaRecorder(recordingStream);

    recordingChunks = [];

    mediaRecorder.addEventListener('dataavailable', (event) => {
      if (event.data && event.data.size > 0) {
        recordingChunks.push(event.data);
      }
    });

    mediaRecorder.addEventListener('stop', () => {
      recordingBlob = new Blob(recordingChunks, {
        type: mediaRecorder.mimeType || 'video/webm',
      });

      recordingUrl = URL.createObjectURL(recordingBlob);

      // 録画用トラックを終了
      recordingStream?.getTracks().forEach((track) => track.stop());

      // 音声の分岐を解除
      try {
        audioEngine.inputNode.disconnect(audioDestination);
      } catch (error) {
        console.warn('音声接続の解除:', error);
      }

      recordingStream = null;
      audioDestination = null;

      recordingState = 'idle';
      updateRecordButton();

      downloadButton.hidden = false;

      status.textContent = '録画完了。動画をダウンロードできます。';
    });

    mediaRecorder.start();

    recordingState = 'recording';
    updateRecordButton();

    status.textContent = '録画中（映像・音声）...';
  } catch (error) {
    console.error(error);

    recordingStream?.getTracks().forEach((track) => track.stop());

    if (audioDestination) {
      try {
        audioEngine.inputNode.disconnect(audioDestination);
      } catch {}
    }

    recordingStream = null;
    audioDestination = null;

    recordingState = 'idle';
    updateRecordButton();

    status.textContent = '録画開始エラー: ' + error.message;
  }
}


// ========================================
// 録画停止
// ========================================

function stopRecording() {
  if (recordingState !== 'recording' || !mediaRecorder) return;

  if (mediaRecorder.state !== 'inactive') {
    mediaRecorder.stop();
  }
}


// ========================================
// 録画ボタン
// ========================================

recordButton.addEventListener('click', () => {
  if (!loaded || loading) return;

  if (recordingState === 'idle') {
    armRecording();
  } else if (recordingState === 'armed') {
    cancelRecordingWait();
  } else if (recordingState === 'recording') {
    stopRecording();
  }
});


// ========================================
// 録画ダウンロード
// ========================================

downloadButton.addEventListener('click', () => {
  if (!recordingBlob || !recordingUrl) return;

  const link = document.createElement('a');

  link.href = recordingUrl;
  link.download = `SB3-Recording-${Date.now()}.webm`;

  document.body.appendChild(link);
  link.click();
  link.remove();
});


// ========================================
// Scaffolding初期化
// ========================================

async function initialize() {
  try {
    if (!window.Scaffolding) {
      throw new Error('TurboWarp Scaffoldingを読み込めませんでした');
    }

    scaffolding = new window.Scaffolding.Scaffolding();

    scaffolding.width = 480;
    scaffolding.height = 360;
    scaffolding.resizeMode = 'preserve-ratio';

    scaffolding.setup();

    scaffolding.vm.setInterpolation(true);

    scaffolding.storage.addWebStore(
      [
        scaffolding.storage.AssetType.ImageVector,
        scaffolding.storage.AssetType.ImageBitmap,
        scaffolding.storage.AssetType.Sound,
      ],
      (asset) =>
        `https://assets.scratch.mit.edu/internalapi/asset/${asset.assetId}.${asset.dataFormat}/get/`
    );

    scaffolding.appendTo(projectElement);

    showDropZone(true);
    updateControls();

    status.textContent = 'SB3ファイルを選択してください';
  } catch (error) {
    console.error(error);
    status.textContent = '初期化エラー: ' + error.message;
  }
}


// ========================================
// 共通プロジェクト読み込み
// ========================================

async function loadProject(buffer, label) {
  if (recordingState === 'armed') {
    cancelRecordingWait();
  }

  // 読み込み前の状態を保存
  const hadProject = loaded;

  loaded = false;
  updateControls();

  showDropZone(true);
  resetMeasurements();

  const totalStart = performance.now();

  try {
    // 既存プロジェクトがある場合だけ停止
    if (hadProject) {
      scaffolding.stopAll();
    }

    // 詳細計測を開始
    const profiler = installLoadProfiling();

    const vmStart = performance.now();

    try {
      // Scaffoldingに読み込ませる
      await scaffolding.loadProject(buffer);
    } finally {
      // 計測用の変更を元に戻す
      profiler.restore();
    }

    const scaffoldingTime = performance.now() - vmStart;

    const p = profiler.profile;

    // 詳細計測結果
    console.info('===== SB3詳細処理計測 =====');

    console.info(
      `ZIP読み込み: ${p.zipLoadMs.toFixed(1)} ms (${p.zipLoadCount}回)`
    );

    console.info(
      `project.json展開: ${p.projectJsonReadMs.toFixed(1)} ms (${p.projectJsonReadCount}回)`
    );

    console.info(
      `画像・音声などの展開: ${p.assetReadMs.toFixed(1)} ms (${p.assetReadCount}回)`
    );

    console.info(
      `その他ファイル展開: ${p.otherEntryReadMs.toFixed(1)} ms (${p.otherEntryReadCount}回)`
    );

    console.info(
      `JSON解析: ${p.jsonParseMs.toFixed(1)} ms (${p.jsonParseCount}回)`
    );

    console.info(
      `Scaffolding全体: ${scaffoldingTime.toFixed(1)} ms`
    );

    // 初回描画の機会をブラウザに与える
    await new Promise(resolve => {
      requestAnimationFrame(() => resolve());
    });

    const totalTime = performance.now() - totalStart;

    loaded = true;

    showDropZone(false);

    status.textContent = `読み込み完了: ${label}`;

    console.info('===== SB3読み込み計測 =====');
    console.info(`Scaffolding読み込み: ${scaffoldingTime.toFixed(1)} ms`);
    console.info(`合計時間: ${totalTime.toFixed(1)} ms`);

  } catch (error) {
    loaded = false;

    showDropZone(true);

    console.error(error);

    status.textContent = '読み込みエラー: ' + error.message;

    throw error;
  } finally {
    resetMeasurements();
    updateControls();
  }
}


// ========================================
// ファイル読み込み（計測）
// ========================================

async function handleFile(file) {
  if (!file || !scaffolding || loading) return;

  if (!file.name.toLowerCase().endsWith('.sb3')) {
    status.textContent = 'SB3ファイルを選択してください';
    return;
  }

  setLoading(true);
  status.textContent = 'プロジェクトを読み込み中...';

  try {
    const fileStart = performance.now();

    // ファイルをArrayBufferとして読み込む
    const buffer = await file.arrayBuffer();

    const fileTime = performance.now() - fileStart;

    console.info('===== ファイル読み込み計測 =====');
    console.info(`ファイル読み込み: ${fileTime.toFixed(1)} ms`);
    console.info(`ファイルサイズ: ${(buffer.byteLength / 1024 / 1024).toFixed(2)} MB`);

    await loadProject(buffer, file.name);

  } catch (error) {
    console.error(error);
  } finally {
    setLoading(false);
    fileInput.value = '';
  }
}


// ========================================
// ドラッグ＆ドロップ
// ========================================

dropZone.addEventListener('click', () => {
  if (!loading) {
    fileInput.click();
  }
});

dropZone.addEventListener('dragover', (event) => {
  event.preventDefault();

  if (!loading) {
    dropZone.classList.add('drag-over');
  }
});

dropZone.addEventListener('dragleave', (event) => {
  if (!dropZone.contains(event.relatedTarget)) {
    dropZone.classList.remove('drag-over');
  }
});

dropZone.addEventListener('drop', (event) => {
  event.preventDefault();

  dropZone.classList.remove('drag-over');

  if (loading) return;

  handleFile(event.dataTransfer.files[0]);
});

window.addEventListener('dragover', (event) => {
  event.preventDefault();
});

window.addEventListener('drop', (event) => {
  event.preventDefault();
});


// ========================================
// 実行
// ========================================

greenFlagButton.addEventListener('click', async () => {
  if (!loaded || !scaffolding || loading) return;

  try {
    // プロジェクトを実行
    scaffolding.greenFlag();

    // 待機中の場合だけ録画開始
    if (recordingState === 'armed') {
      await startRecording();
    }

    status.textContent =
      recordingState === 'recording'
        ? 'プロジェクト実行中・録画中'
        : 'プロジェクト実行中';
  } catch (error) {
    console.error(error);
    status.textContent = '実行エラー: ' + error.message;
  }
});


// ========================================
// 停止
// ========================================

stopButton.addEventListener('click', () => {
  if (!loaded || !scaffolding || loading) return;

  try {
    scaffolding.stopAll();

    status.textContent = 'プロジェクトを停止しました';
  } catch (error) {
    console.error(error);
    status.textContent = '停止エラー: ' + error.message;
  }
});


// ========================================
// ScratchプロジェクトID読み込み
// ========================================

async function loadProjectById() {
  const id = projectIdInput.value.trim();

  if (!/^\d+$/.test(id)) {
    status.textContent = '正しいプロジェクトIDを入力してください';
    return;
  }

  if (!scaffolding || loading) return;

  setLoading(true);

  status.textContent = 'プロジェクト情報を取得中...';

  try {
    const metadataResponse = await fetch(
      `https://trampoline.turbowarp.org/api/projects/${id}`
    );

    if (!metadataResponse.ok) {
      throw new Error('プロジェクトが見つからないか、公開されていません');
    }

    const metadata = await metadataResponse.json();

    if (!metadata.project_token) {
      throw new Error('プロジェクトトークンを取得できませんでした');
    }

    status.textContent = 'Scratchプロジェクトをダウンロード中...';

    const projectResponse = await fetch(
      `https://projects.scratch.mit.edu/${id}?token=${encodeURIComponent(
        metadata.project_token
      )}`
    );

    if (!projectResponse.ok) {
      throw new Error('プロジェクトデータの取得に失敗しました');
    }

    const projectData = await projectResponse.arrayBuffer();

    status.textContent = 'プロジェクトを読み込み中...';

    await loadProject(projectData, `プロジェクトID: ${id}`);
  } catch (error) {
    console.error(error);
    status.textContent = '読み込みエラー: ' + error.message;
  } finally {
    setLoading(false);
  }
}

loadByIdButton.addEventListener('click', loadProjectById);

projectIdInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    loadProjectById();
  }
});


// ========================================
// 終了時の後片付け
// ========================================

window.addEventListener('beforeunload', () => {
  if (recordingState === 'recording') {
    stopRecording();
  }

  if (recordingUrl) {
    URL.revokeObjectURL(recordingUrl);
  }
});


// ========================================
// 起動
// ========================================

initialize();
