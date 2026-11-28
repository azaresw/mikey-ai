
const STRENGTH_NAMES = ['Light', 'Standard', 'Strong', 'Extreme'];

const el = {
  startBtn: document.getElementById('startBtn'),
  stopBtn: document.getElementById('stopBtn'),
  status: document.getElementById('status'),
  badge: document.getElementById('engineBadge'),
  scope: document.getElementById('scope'),
  inBar: document.getElementById('inBar'),
  outBar: document.getElementById('outBar'),
  nrBar: document.getElementById('nrBar'),
  inDb: document.getElementById('inDb'),
  outDb: document.getElementById('outDb'),
  nrDb: document.getElementById('nrDb'),
  strength: document.getElementById('strength'),
  strengthLabel: document.getElementById('strengthLabel'),
  bypassBtn: document.getElementById('bypassBtn'),
  monitorBtn: document.getElementById('monitorBtn'),
  autoBtn: document.getElementById('autoBtn'),
  recBtn: document.getElementById('recBtn'),
  recTime: document.getElementById('recTime'),
  player: document.getElementById('player'),
  download: document.getElementById('download'),
};

const state = {
  audio: null,
  stream: null,
  node: null,
  monitor: null,
  analyser: null,
  recordDest: null,
  recorder: null,
  chunks: [],
  running: false,
  bypass: false,
  listening: false,
  autoLevel: true,
  strength: 2,
  raf: 0,
  recTimer: 0,
  recStart: 0,
  scopeBuf: null,
};

/* ------------------------------------------------------------------ audio -- */

function setStatus(text) {
  el.status.textContent = text;
}

async function start() {
  if (state.running) return;
  el.startBtn.disabled = true;
  setStatus('Asking for the microphone…');

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        // Let Mikey do the work: the phone's own AGC/denoiser would fight ours.
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
      },
      video: false,
    });
  } catch (err) {
    el.startBtn.disabled = false;
    setStatus(
      err && err.name === 'NotAllowedError'
        ? 'Microphone blocked. Allow mic access for this site, then hit start again.'
        : 'No microphone found. Plug one in or check the phone’s mic permissions.',
    );
    return;
  }

  try {
    const audio = new AudioContext({ latencyHint: 'interactive' });
    await audio.audioWorklet.addModule('./worklets/noise-processor.js');

    const node = new AudioWorkletNode(audio, 'mikey-noise', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
      channelCountMode: 'explicit',
    });

    const source = audio.createMediaStreamSource(stream);
    const monitor = audio.createGain();
    monitor.gain.value = 0;
    const analyser = audio.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.55;
    const recordDest = audio.createMediaStreamDestination();

    source.connect(node);
    node.connect(analyser);
    node.connect(monitor);
    node.connect(recordDest);
    monitor.connect(audio.destination);

    node.port.onmessage = onEngineMessage;
    node.port.postMessage({ type: 'strength', value: state.strength });
    node.port.postMessage({ type: 'bypass', value: state.bypass });
    node.port.postMessage({ type: 'autoLevel', value: state.autoLevel });

    if (audio.state === 'suspended') await audio.resume();

    Object.assign(state, {
      audio,
      stream,
      node,
      monitor,
      analyser,
      recordDest,
      running: true,
    });

    el.badge.textContent = `${(audio.sampleRate / 1000).toFixed(1)} kHz`;
    el.startBtn.hidden = true;
    el.stopBtn.hidden = false;
    el.startBtn.disabled = false;
    setStatus('Engine live · all processing on this device. Headphones on, then tap “Listen live”.');
    drawScope();
  } catch (err) {
    console.error(err);
    stream.getTracks().forEach((t) => t.stop());
    el.startBtn.disabled = false;
    setStatus('This browser refused the audio worklet. Chrome on Android works best.');
  }
}

function stop() {
  stopRecording();
  if (state.stream) state.stream.getTracks().forEach((t) => t.stop());
  if (state.audio) state.audio.close();
  cancelAnimationFrame(state.raf);
  Object.assign(state, {
    audio: null,
    stream: null,
    node: null,
    monitor: null,
    analyser: null,
    recordDest: null,
    running: false,
  });
  el.startBtn.hidden = false;
  el.stopBtn.hidden = true;
  el.startBtn.disabled = false;
  el.badge.textContent = 'on-device';
  el.monitorBtn.setAttribute('aria-pressed', 'false');
  el.monitorBtn.classList.remove('on');
  state.listening = false;
  [el.inDb, el.outDb, el.nrDb].forEach((n) => (n.textContent = '—'));
  [el.inBar, el.outBar, el.nrBar].forEach((n) => (n.style.width = '0%'));
  clearScope();
  setStatus('Stopped. Tap start to go live again.');
}

function onEngineMessage(event) {
  const msg = event.data || {};
  if (msg.type === 'meters') {
    el.inDb.textContent = `${msg.inDb.toFixed(0)} dB`;
    el.outDb.textContent = `${msg.outDb.toFixed(0)} dB`;
    el.nrDb.textContent = `${msg.nrDb.toFixed(1)} dB`;
    el.inBar.style.width = `${levelToPercent(msg.inDb)}%`;
    el.outBar.style.width = `${levelToPercent(msg.outDb)}%`;
    el.nrBar.style.width = `${Math.min(100, (msg.nrDb / 28) * 100)}%`;
  } else if (msg.type === 'ready') {
    el.badge.textContent = `${(msg.sampleRate / 1000).toFixed(1)} kHz`;
    if (state.audio) {
      const ms = Math.round(
        (state.audio.baseLatency + (msg.latencySamples || 0) / msg.sampleRate) * 1000,
      );
      setStatus(
        `Engine live · ~${ms} ms latency · all processing on this device. Headphones on, then tap “Listen live”.`,
      );
    }
  }
}

function levelToPercent(db) {
  return Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
}

/* ------------------------------------------------------------------ scope -- */

function drawScope() {
  const canvas = el.scope;
  const g = canvas.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);

  const resize = () => {
    const w = canvas.clientWidth || 320;
    const h = 120;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
  };
  resize();

  const render = () => {
    state.raf = requestAnimationFrame(render);
    if (!state.analyser) return;
    resize();
    const analyser = state.analyser;
    if (!state.scopeBuf || state.scopeBuf.length !== analyser.fftSize) {
      state.scopeBuf = new Float32Array(analyser.fftSize);
    }
    analyser.getFloatTimeDomainData(state.scopeBuf);

    const w = canvas.width;
    const h = canvas.height;
    g.clearRect(0, 0, w, h);

    const grad = g.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, 'rgba(82, 232, 255, 0.9)');
    grad.addColorStop(0.55, 'rgba(180, 255, 82, 0.95)');
    grad.addColorStop(1, 'rgba(180, 255, 82, 0.9)');

    g.lineWidth = 2 * dpr;
    g.strokeStyle = grad;
    g.shadowColor = 'rgba(180, 255, 82, 0.45)';
    g.shadowBlur = 10 * dpr;
    g.beginPath();
    const buf = state.scopeBuf;
    const step = buf.length / w;
    for (let x = 0; x < w; x++) {
      const sample = buf[Math.floor(x * step)] || 0;
      const y = h / 2 - sample * (h * 0.42);
      if (x === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();
    g.shadowBlur = 0;

    g.strokeStyle = 'rgba(255,255,255,0.08)';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(0, h / 2);
    g.lineTo(w, h / 2);
    g.stroke();
  };
  cancelAnimationFrame(state.raf);
  render();
}

function clearScope() {
  const canvas = el.scope;
  const g = canvas.getContext('2d');
  g.clearRect(0, 0, canvas.width, canvas.height);
}

/* ---------------------------------------------------------------- controls -- */

el.startBtn.addEventListener('click', start);
el.stopBtn.addEventListener('click', stop);

el.strength.addEventListener('input', () => {
  state.strength = Number(el.strength.value);
  el.strengthLabel.textContent = STRENGTH_NAMES[state.strength];
  if (state.node) state.node.port.postMessage({ type: 'strength', value: state.strength });
});

el.bypassBtn.addEventListener('click', () => {
  state.bypass = !state.bypass;
  el.bypassBtn.setAttribute('aria-pressed', String(state.bypass));
  el.bypassBtn.textContent = state.bypass ? 'Bypass · ON' : 'Bypass · hear raw';
  if (state.node) state.node.port.postMessage({ type: 'bypass', value: state.bypass });
});

el.monitorBtn.addEventListener('click', () => {
  state.listening = !state.listening;
  el.monitorBtn.setAttribute('aria-pressed', String(state.listening));
  if (state.monitor) {
    state.monitor.gain.setTargetAtTime(state.listening ? 1 : 0, state.audio.currentTime, 0.02);
  }
  if (state.listening && !state.running) {
    setStatus('Start Mikey first, then tap listen.');
    state.listening = false;
    el.monitorBtn.setAttribute('aria-pressed', 'false');
  }
});

el.autoBtn.addEventListener('click', () => {
  state.autoLevel = !state.autoLevel;
  el.autoBtn.setAttribute('aria-pressed', String(state.autoLevel));
  el.autoBtn.classList.toggle('on', state.autoLevel);
  if (state.node) state.node.port.postMessage({ type: 'autoLevel', value: state.autoLevel });
});

/* --------------------------------------------------------------- recording -- */

function pickMime() {
  const options = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
  for (const type of options) {
    if (window.MediaRecorder && MediaRecorder.isTypeSupported(type)) return type;
  }
  return '';
}

el.recBtn.addEventListener('click', () => {
  if (!state.running) {
    setStatus('Start Mikey first, then record a clip.');
    return;
  }
  if (state.recorder) stopRecording();
  else startRecording();
});

function startRecording() {
  const mimeType = pickMime();
  try {
    state.recorder = new MediaRecorder(
      state.recordDest.stream,
      mimeType ? { mimeType, audioBitsPerSecond: 128000 } : undefined,
    );
  } catch (err) {
    setStatus('This browser cannot record the cleaned stream.');
    return;
  }
  state.chunks = [];
  state.recorder.ondataavailable = (e) => {
    if (e.data && e.data.size) state.chunks.push(e.data);
  };
  state.recorder.onstop = () => {
    const type = state.recorder.mimeType || 'audio/webm';
    const blob = new Blob(state.chunks, { type });
    const url = URL.createObjectURL(blob);
    el.player.src = url;
    el.player.hidden = false;
    el.download.href = url;
    el.download.download = 'mikey-clean.webm';
    el.download.hidden = false;
    el.recBtn.classList.remove('recording');
    el.recBtn.textContent = '● Record cleaned sound';
    state.recorder = null;
  };
  state.recorder.start(250);
  state.recStart = performance.now();
  el.recBtn.classList.add('recording');
  el.recBtn.textContent = '■ Stop and keep clip';
  state.recTimer = setInterval(() => {
    const s = Math.floor((performance.now() - state.recStart) / 1000);
    el.recTime.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }, 250);
}

function stopRecording() {
  clearInterval(state.recTimer);
  if (state.recorder && state.recorder.state !== 'inactive') state.recorder.stop();
}

/* keep the layout glued to the phone's safe areas on rotate */
window.addEventListener('resize', () => {
  if (state.running) clearScope();
});
