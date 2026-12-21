// Run with Node. No camera, model, or network is used.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

function cameraSource(track, processor, onFrame) {
  const context = vm.createContext({
    track, onFrame, MediaStreamTrackProcessor: processor, performance,
    fetch: async () => ({json: async () => ({enabled: false})}),
    document: {addEventListener() {}}, window: {addEventListener() {}},
  });
  const source = fs.readFileSync(path.join(__dirname, '../companion/reachy.js'), 'utf8');
  vm.runInContext(source, context);
  return vm.runInContext('new CameraFrameSource(track,onFrame)', context);
}

test('only the newest frame stays open and late frames are discarded on stop', async () => {
  let deliver, stopped = 0, released = 0, cancelled = 0, arrivals = 0;
  const track = {clone: () => ({stop() {stopped++;}})};
  const reader = {
    read: () => new Promise(resolve => {deliver = resolve;}),
    cancel: async () => {cancelled++;},
    releaseLock: () => {released++;},
  };
  class Processor {
    constructor(options) {
      assert.equal(options.maxBufferSize, 1);
      this.readable = {getReader: () => reader};
    }
  }
  const camera = cameraSource(track, Processor, () => {arrivals++;});
  const frame = () => ({closed: false, close() {this.closed = true;}});
  const first = frame(), second = frame(), late = frame();
  deliver({value: first});await new Promise(setImmediate);
  deliver({value: second});await new Promise(setImmediate);
  assert.equal(camera.frame, second);
  assert.ok(first.closed && !second.closed && camera.arrived > 0);
  assert.equal(arrivals, 2);
  camera.close();camera.close();
  deliver({value: late});await new Promise(setImmediate);
  assert.ok(second.closed && late.closed);
  assert.equal(camera.frame, null);
  assert.deepEqual([arrivals, stopped, released, cancelled], [2, 1, 1, 1]);
});

test('a browser without a frame processor retains the regular preview path', () => {
  const camera = cameraSource({clone: () => assert.fail('unnecessary camera clone')}, undefined, () => {});
  assert.equal(camera.frame, null);
  assert.doesNotThrow(() => camera.close());
});

test('an unavailable optional camera identifies the device and offers the robot camera', async () => {
  for (const [name, advice] of [['NotAllowedError', 'Allow camera access'], ['NotReadableError', 'connected and available']]) {
    const context = vm.createContext({
      $: () => ({value: 'selected-camera'}),
      document: {addEventListener() {}}, window: {addEventListener() {}},
      navigator: {mediaDevices: {getUserMedia: async () => {throw new DOMException('Camera failed', name);}}},
    });
    context.monitor={epoch:1};
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../companion/monitor-core.js'), 'utf8'), context);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../companion/companion.js'), 'utf8'), context);
    await assert.rejects(vm.runInContext('Companion.safetyCamera()', context), error =>
      error.message.includes('fixed safety camera') && error.message.includes(advice) && error.message.toLowerCase().includes('select reachy camera'));
  }
});

test('losing the preview keeps a healthy independent safety feed and stops an unbacked monitor', async () => {
  const source = fs.readFileSync(path.join(__dirname,'../companion/ui.js'),'utf8');
  const camera = source.slice(source.indexOf('async function startCamera('),source.indexOf('function motionFrame('));
  const ctx = vm.createContext({
    Option: class {}, elements: new Map(), monitor:{enabled:true}, Companion:{fixedVideo:{}},
    events:[], stream:null, track:{label:'fixture',getSettings:()=>({deviceId:'test'})},
  });
  vm.runInContext(`
    const $=id=>{if(!elements.has(id))elements.set(id,{play:async()=>{},replaceChildren(){}});return elements.get(id);};
    const getAppMedia=async()=>({getVideoTracks:()=>[track]});
    const appMediaDevices=async()=>[];
    const message=()=>{},stopCamera=()=>{stream=null;};
    const stopMonitoring=async()=>events.push('stop'),monitorMessage=text=>events.push(text);
  `+camera,ctx);
  await vm.runInContext('startCamera()',ctx);
  const ended=ctx.track.onended;
  ended();
  assert.equal(ctx.stream,null);
  assert.deepEqual(ctx.events,['Reachy video disconnected. Safety monitoring continues on the fixed camera.']);
  ctx.Companion.fixedVideo=null;
  ended();
  assert.equal(ctx.events.length,1);
  await vm.runInContext('startCamera()',ctx);
  ctx.track.onended();await new Promise(setImmediate);
  assert.equal(ctx.events[1],'stop');
  assert.match(ctx.events[2],/restart monitoring/);
});

test('frames from the fixed safety feed continue entering the review queue if the Reachy preview is gone',()=>{
  const source=fs.readFileSync(path.join(__dirname,'../companion/monitoring.js'),'utf8');
  const capture=source.slice(source.indexOf('function captureMonitorFrame('),source.indexOf('function captureHiddenCameraFrame('));
  const rows=[];
  const fixed={videoWidth:640,videoHeight:480};
  const ctx=vm.createContext({
    Companion:{fixedVideo:fixed,safetyView:()=>fixed},stream:null, monitorNow:()=>100,
    document:{createElement:()=>({getContext:()=>({drawImage(){}}),toDataURL:()=>'fixture'})},
    motionFrame:()=>[20],bounded:()=>30,$:()=>({checked:true}),
    monitor:{frames:{push(){}},reviewQueue:{push:r=>rows.push(r)},lastSafetyCapture:null,captureCount:0},
  });
  vm.runInContext(capture+'\ncaptureMonitorFrame();',ctx);
  assert.equal(rows.length,1);
  assert.equal(rows[0].camera_view,'fixed');
});
