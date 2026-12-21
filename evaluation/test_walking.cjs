const assert = require('node:assert/strict');
const test = require('node:test');
require('../companion/monitor-core.js');
const front={yaw:0,pitch:0}, k={cx:.5,cy:.5,fx:.7,fy:.8};
const person=(x,y,face)=>({x,y,body:1,...face});

test('a silent walker is acquired on two samples and stays associated through camera yaw',()=>{
  const t=new MonitorCore.PersonTrack();
  assert.equal(t.observe([person(.72,.5)],front,1000,k,false),null);
  assert(t.observe([person(.72,.5)],front,1310,k,false).yaw < -12);
  const bearing=t.floorBearing(1310);
  assert(bearing<0);
  const ahead={yaw:bearing,pitch:0};
  assert(Math.abs(t.observe([person(.5,.5)],ahead,2200,k,false).yaw)<1);
  assert.equal(t.floorBearing(2200),bearing);
  assert.equal(t.floorBearing(13000),null);
});

test('ambiguous people cannot initialize or steal a track, and the fall query uses evidence time',()=>{
  const t=new MonitorCore.PersonTrack();
  const pair=[person(.36,.6),person(.72,.6)];
  assert.equal(t.observe(pair,front,500,k,false),null);
  assert.equal(t.observe(pair,front,800,k,false),null);
  t.observe([person(.36,.6)],front,1000,k,false);
  t.observe([person(.36,.6)],front,1400,k,false);
  const left=t.floorBearing(1400);
  assert(left>0);
  assert.equal(t.observe([person(.34,.5),person(.38,.5)],front,1800,k,false),null);
  assert.equal(t.floorBearing(1800),null);
  assert.equal(t.observe([person(.98,.5)],front,2200,k,false),null);
  t.observe([person(.98,.5)],front,5000,k,false);
  t.observe([person(.98,.5)],front,5400,k,false);
  assert.equal(t.floorBearing(1500),left);
  assert(t.floorBearing(5400)<0);
  t.reset();assert.equal(t.floorBearing(5400),null);
});

test('eye-level conversation and torso following can use the same temporary track',()=>{
  const t=new MonitorCore.PersonTrack(), p=person(.5,.6,{face_x:.5,face_y:.21});
  t.observe([p],front,1000,k,false);
  assert(t.observe([p],front,1300,k,false).pitch>0);
  assert(t.observe([p],front,1600,k,true).pitch<0);
});

test('a floor bearing requires recent evidence from the robot camera throughout the fall window',()=>{
  const t={floorBearing:stamp=>stamp===2100?14:null};
  const event={start:1.5,end:2.1}, view=(timestamp,camera_view)=>({timestamp,camera_view});
  assert.equal(MonitorCore.fallViewBearing(event,[view(2.0,'left')],t),14);
  assert.equal(MonitorCore.fallViewBearing(event,[view(1.5,'fixed'),view(2.1,'left')],t),null);
  assert.equal(MonitorCore.fallViewBearing(event,[view(2.1,'fixed')],t),null);
  assert.equal(MonitorCore.fallViewBearing(event,[view(1.5,'front')],t),null);
});
