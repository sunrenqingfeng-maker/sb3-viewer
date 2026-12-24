
import './style.css';

// ========================================
// DOM要素
// ========================================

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

// ========================================
// 状態管理
// ========================================

let scaffolding = null;
let loaded = false;
let loading = false;

let playerReady = null;

// ========================================
// 録画関連
// ========================================

let mediaRecorder = null;
let recordingChunks = [];
let recordingBlob = null;
let recordingUrl = null;

let recordingState = 'idle';

let recordingStream = null;
let audioDestination = null;

// ========================================
// アップロード画面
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

projectElement.style.position = 'relative';

function showDropZone(show) {
  dropZone.style.display = show ? 'flex' : 'none';
}

async function showUploadScreen() {
  if (scaffolding) {
    scaffolding.stopAll();
  }

  if (recordingState === 'armed') {
    cancelRecordingWait();
  }

  if (recordingState === 'recording' && mediaRecorder) {
    const recorder = mediaRecorder;

    const stopped = new Promise((resolve) => {
      recorder.addEventListener('stop', resolve, { once: true });
    });

    stopRecording();

    if (recorder.state !== 'inactive') {
      await stopped;
    }
  }

  loaded = false;

  resetMeasurements();
  showDropZone(true);
  updateControls();

  status.textContent = 'SB3ファイルを選択してください';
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
// パフォーマンス測定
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

    fpsHistory.push({
      time: now,
      value: fps,
    });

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
// 応答遅延測定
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
// 録画ボタン表示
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

// ========================================
// 録画待機
// ========================================

function armRecording() {
  if (!loaded || recordingState !== 'idle') return;

  clearOldRecording();

  recordingState = 'armed';
  updateRecordButton();

  status.textContent =
    '録画待機中。緑の旗を押すと録画を開始します。';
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
  if (!loaded || recordingState !== 'armed' || !scaffolding) {
    return;
  }

  const canvas = projectElement.querySelector('canvas');
  const audioEngine = scaffolding.audioEngine;

  if (!canvas || !canvas.captureStream) {
    status.textContent = '描画画面の録画に対応していません';

    recordingState = 'idle';
    updateRecordButton();

    return;
  }

  if (
    !audioEngine ||
    !audioEngine.audioContext ||
    !audioEngine.inputNode
  ) {
    status.textContent = 'Scratch音声エンジンを取得できません';

    recordingState = 'idle';
    updateRecordButton();

    return;
  }

  try {
    const audioContext = audioEngine.audioContext;

    if (audioContext.state === 'suspended') {
      await audioContext.resume();
    }

    const videoStream = canvas.captureStream(30);

    audioDestination = audioContext.createMediaStreamDestination();

    audioEngine.inputNode.connect(audioDestination);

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

      recordingStream?.getTracks().forEach((track) => {
        track.stop();
      });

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

      status.textContent =
        '録画完了。動画をダウンロードできます。';
    });

    mediaRecorder.start();

    recordingState = 'recording';
    updateRecordButton();

    status.textContent = '録画中（映像・音声）...';

  } catch (error) {
    console.error(error);

    recordingStream?.getTracks().forEach((track) => {
      track.stop();
    });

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
    status.textContent = 'プレイヤーを準備しています...';

    if (!window.Scaffolding) {
      throw new Error(
        'TurboWarp Scaffoldingを読み込めませんでした'
      );
    }

    scaffolding = new window.Scaffolding.Scaffolding();

    scaffolding.width = 480;
    scaffolding.height = 360;
    scaffolding.resizeMode = 'preserve-ratio';

    scaffolding.setup();

    // VMをConsoleから調査できるようにする
    window.sb3VM = scaffolding.vm;

    // TurboWarpコンパイラを有効化
    scaffolding.vm.setRuntimeOptions({
      enabled: true,
    });

    // 補間機能を無効化
    scaffolding.vm.setInterpolation(false);

    // Scratchアセットの保存先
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

    projectElement.appendChild(dropZone);

    showDropZone(true);

    loaded = false;

    updateControls();

    status.textContent = 'SB3ファイルを選択してください';

    console.info('Scaffoldingの初期化が完了しました');

  } catch (error) {
    console.error(error);

    scaffolding = null;

    status.textContent =
      '初期化エラー: ' + error.message;

    throw error;
  }
}

// ========================================
// ファイルサイズ表示
// ========================================

function formatFileSize(bytes) {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / 1024 / 1024).toFixed(3)} MB`;
  }

  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(2)} KB`;
  }

  return `${bytes.toLocaleString()} bytes`;
}

// ========================================
// 読み込み結果レポート
// ========================================

function showLoadReport(label, details) {
  const rows = [
    {
      項目: '読み込み結果',
      内容: '成功',
    },
    {
      項目: 'プロジェクト',
      内容: label,
    },
    {
      項目: '取得元',
      内容: details.source || '不明',
    },
    {
      項目: 'データ形式',
      内容: details.format || '不明',
    },
    {
      項目: 'ファイルサイズ',
      内容: details.bytes != null
        ? `${formatFileSize(details.bytes)} (${details.bytes.toLocaleString()} bytes)`
        : '不明',
    },
  ];

  if (details.httpStatus != null) {
    rows.push({
      項目: 'HTTPステータス',
      内容: details.httpStatus,
    });
  }

  if (details.contentType) {
    rows.push({
      項目: 'Content-Type',
      内容: details.contentType,
    });
  }

  if (details.signature) {
    rows.push({
      項目: '先頭4バイト',
      内容: details.signature,
    });
  }

  if (details.readTime != null) {
    rows.push({
      項目: 'ファイル読み込み',
      内容: `${details.readTime.toFixed(1)} ms`,
    });
  }

  if (details.downloadTime != null) {
    rows.push({
      項目: 'ダウンロード時間',
      内容: `${details.downloadTime.toFixed(1)} ms`,
    });
  }

  if (details.parseTime != null) {
    rows.push({
      項目: 'JSON解析時間',
      内容: `${details.parseTime.toFixed(1)} ms`,
    });
  }

  rows.push(
    {
      項目: 'Scaffolding読み込み',
      内容: `${details.scaffoldingTime.toFixed(1)} ms`,
    },
    {
      項目: '合計時間',
      内容: `${details.totalTime.toFixed(1)} ms`,
    }
  );

  console.groupCollapsed(`📊 読み込み結果：${label}`);
  console.table(rows);
  console.groupEnd();
}

// ========================================
// 共通プロジェクト読み込み
// ========================================

async function loadProject(buffer, label, details = {}) {
  await playerReady;

  if (!scaffolding) {
    throw new Error('プレイヤーが初期化されていません');
  }

  if (recordingState === 'armed') {
    cancelRecordingWait();
  }

  if (recordingState === 'recording') {
    stopRecording();
  }

  const hadProject = loaded;

  loaded = false;
  updateControls();

  showDropZone(true);

  resetMeasurements();

  const totalStart = performance.now();

  try {
    if (hadProject) {
      scaffolding.stopAll();
    }

    const vmStart = performance.now();

    await scaffolding.loadProject(buffer);

    const scaffoldingTime = performance.now() - vmStart;

    await new Promise((resolve) => {
      requestAnimationFrame(() => resolve());
    });

    const totalTime = performance.now() - totalStart;

    loaded = true;

    showDropZone(false);

    status.textContent = `読み込み完了: ${label}`;

    // すべての計測結果を一度に表示
    showLoadReport(label, {
      ...details,
      scaffoldingTime,
      totalTime,
    });

  } catch (error) {
    loaded = false;

    showDropZone(true);

    console.error(error);

    status.textContent =
      '読み込みエラー: ' + error.message;

    throw error;

  } finally {
    resetMeasurements();
    updateControls();
  }
}

// ========================================
// ファイル読み込み
// ========================================

async function handleFile(file) {
  if (!file || loading) return;

  if (!file.name.toLowerCase().endsWith('.sb3')) {
    status.textContent = 'SB3ファイルを選択してください';
    return;
  }

  setLoading(true);

  status.textContent = 'プロジェクトを読み込み中...';

  try {
    await playerReady;

    const fileStart = performance.now();

    const buffer = await file.arrayBuffer();

    const fileTime = performance.now() - fileStart;

    await loadProject(buffer, file.name, {
      source: 'ファイルアップロード',
      format: 'SB3 (ZIP)',
      bytes: buffer.byteLength,
      readTime: fileTime,
    });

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
    scaffolding.greenFlag();

    if (recordingState === 'armed') {
      await startRecording();
    }

    status.textContent =
      recordingState === 'recording'
        ? 'プロジェクト実行中・録画中'
        : 'プロジェクト実行中';

  } catch (error) {
    console.error(error);

    status.textContent =
      '実行エラー: ' + error.message;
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

    status.textContent =
      '停止エラー: ' + error.message;
  }
});

// ========================================
// ScratchプロジェクトID読み込み
// ========================================

async function loadProjectById() {
  const id = projectIdInput.value.trim();

  if (id === '') {
    if (loading) return;

    await showUploadScreen();
    return;
  }

  if (!/^\d+$/.test(id)) {
    status.textContent = '正しいプロジェクトIDを入力してください';
    return;
  }

  if (loading) return;

  setLoading(true);

  status.textContent = 'プロジェクト情報を取得中...';

  try {
    await playerReady;

    // TurboWarpからプロジェクト情報を取得
    const metadataResponse = await fetch(
      `https://trampoline.turbowarp.org/api/projects/${id}`
    );

    if (!metadataResponse.ok) {
      throw new Error(
        'プロジェクトが見つからないか、公開されていません'
      );
    }

    const metadata = await metadataResponse.json();

    if (!metadata.project_token) {
      throw new Error(
        'プロジェクトトークンを取得できませんでした'
      );
    }

    status.textContent = 'Scratchプロジェクトをダウンロード中...';

    // Scratchからプロジェクトを取得
    const downloadStart = performance.now();

    const projectResponse = await fetch(
      `https://projects.scratch.mit.edu/${id}?token=${encodeURIComponent(metadata.project_token)}`
    );

    if (!projectResponse.ok) {
      throw new Error(
        'プロジェクトデータの取得に失敗しました'
      );
    }

    const projectData = await projectResponse.arrayBuffer();

    const downloadTime = performance.now() - downloadStart;

    // ========================================
    // データ形式の判定
    // ========================================

    const header = new Uint8Array(projectData.slice(0, 4));

    const signature = Array.from(header)
      .map(byte => byte.toString(16).padStart(2, '0'))
      .join(' ');

    const isZip =
      signature.startsWith('50 4b 03 04') ||
      signature.startsWith('50 4b 05 06') ||
      signature.startsWith('50 4b 07 08');

    let projectDataForLoad = projectData;
    let format = 'SB3 (ZIP)';
    let parseTime = null;

    if (!isZip) {
      format = 'JSON';

      const parseStart = performance.now();

      try {
        projectDataForLoad = JSON.parse(
          new TextDecoder().decode(projectData)
        );
      } catch (error) {
        throw new Error(
          '取得データをJSONとして解析できません: ' + error.message
        );
      }

      parseTime = performance.now() - parseStart;
    }

    status.textContent = 'プロジェクトを読み込み中...';

    await loadProject(
      projectDataForLoad,
      `プロジェクトID: ${id}`,
      {
        source: 'Scratch ID',
        format,
        bytes: projectData.byteLength,
        httpStatus: projectResponse.status,
        contentType: projectResponse.headers.get('content-type'),
        signature,
        downloadTime,
        parseTime,
      }
    );

  } catch (error) {
    console.error(error);

    status.textContent =
      '読み込みエラー: ' + error.message;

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
// サイト起動
// ========================================

playerReady = initialize();
