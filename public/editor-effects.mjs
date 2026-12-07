const $ = (id) => document.getElementById(id);
const defaults = { 'crop-ratio': 'original', rotation: '0', 'max-height': '0', 'crop-x': '0', 'crop-y': '0',
  'crop-width': '100', 'crop-height': '100', speed: '1', volume: '100' };
const toggles = ['flip-x', 'flip-y', 'mute', 'loop-range'];
const video = $('preview');
const canvas = $('effects-preview');
const stage = $('video-stage');

function bounded(id, min, max, fallback) {
  const value = $(id).valueAsNumber;
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function cropArea(videoWidth, videoHeight, rotation) {
  const ratio = $('crop-ratio').value;
  if (ratio === 'original' || !videoWidth || !videoHeight) return null;
  if (ratio === 'custom') {
    const x = bounded('crop-x', 0, 95, 0);
    const y = bounded('crop-y', 0, 95, 0);
    return {
      x: x / 100, y: y / 100,
      width: bounded('crop-width', 5, 100 - x, 100 - x) / 100,
      height: bounded('crop-height', 5, 100 - y, 100 - y) / 100,
    };
  }
  const [width, height] = ratio.split(':').map(Number);
  const target = rotation % 180 ? height / width : width / height;
  const source = videoWidth / videoHeight;
  const fractionWidth = Math.min(1, target / source);
  const fractionHeight = Math.min(1, source / target);
  return { x: (1 - fractionWidth) / 2, y: (1 - fractionHeight) / 2, width: fractionWidth, height: fractionHeight };
}

export function readEffects() {
  const rotation = Number($('rotation').value);
  const { videoWidth, videoHeight } = video;
  return {
    crop: cropArea(videoWidth, videoHeight, rotation), rotation, videoWidth, videoHeight,
    maxHeight: Number($('max-height').value), speed: Number($('speed').value),
    flipX: $('flip-x').checked, flipY: $('flip-y').checked,
    volume: $('mute').checked ? 0 : bounded('volume', 0, 100, 100) / 100,
  };
}

export function loopSelected() { return $('loop-range').checked; }

function drawFrame(target, effects, previewLimit = Infinity) {
  if (video.readyState < 2 || !effects.videoWidth || !effects.videoHeight) return false;
  const { x, y, width, height } = effects.crop || { x: 0, y: 0, width: 1, height: 1 };
  const widthIn = Math.max(1, Math.round(width * effects.videoWidth));
  const heightIn = Math.max(1, Math.round(height * effects.videoHeight));
  const rotated = effects.rotation % 180 !== 0;
  const widthOut = rotated ? heightIn : widthIn;
  const heightOut = rotated ? widthIn : heightIn;
  const scale = Math.min(1, (effects.maxHeight || Infinity) / heightOut, previewLimit / Math.max(widthOut, heightOut));
  const frameWidth = Math.max(1, Math.round(widthOut * scale));
  const frameHeight = Math.max(1, Math.round(heightOut * scale));
  if (target.width !== frameWidth || target.height !== frameHeight) {
    target.width = frameWidth;
    target.height = frameHeight;
  }
  const context = target.getContext('2d');
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, frameWidth, frameHeight);
  context.translate(frameWidth / 2, frameHeight / 2);
  context.scale(effects.flipX ? -1 : 1, effects.flipY ? -1 : 1);
  context.rotate(effects.rotation * Math.PI / 180);
  context.scale(scale, scale);
  context.drawImage(video, Math.round(x * effects.videoWidth), Math.round(y * effects.videoHeight),
    widthIn, heightIn, -widthIn / 2, -heightIn / 2, widthIn, heightIn);
  return true;
}

let previewEffects;
export function paintEffects() {
  if (previewEffects) drawFrame(canvas, previewEffects, 960);
}

function refresh() {
  const effects = readEffects();
  const transformed = Boolean(effects.crop || effects.rotation || effects.flipX || effects.flipY || effects.maxHeight);
  previewEffects = transformed ? effects : null;
  canvas.hidden = !transformed;
  stage.classList.toggle('processed', transformed);
  $('custom-crop').hidden = $('crop-ratio').value !== 'custom';
  video.playbackRate = effects.speed;
  video.volume = effects.volume;
  video.muted = effects.volume === 0;
  paintEffects();
}

for (const id of [...Object.keys(defaults), ...toggles]) $(id).addEventListener('change', refresh);
for (const event of ['loadeddata', 'seeked']) video.addEventListener(event, () => {
  if (event === 'loadeddata') refresh();
  else paintEffects();
});

$('reset-effects').addEventListener('click', resetEffects);
export function resetEffects() {
  for (const [id, value] of Object.entries(defaults)) $(id).value = value;
  for (const id of toggles) $(id).checked = false;
  refresh();
}

export function snapshotFrame() {
  const target = document.createElement('canvas');
  if (!drawFrame(target, readEffects())) return Promise.resolve(null);
  return new Promise((resolve) => target.toBlob(resolve, 'image/png'));
}
