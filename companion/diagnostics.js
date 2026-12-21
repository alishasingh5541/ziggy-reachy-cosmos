'use strict';
let diagnosticState={active:false},diagnosticUploading=false;
function showDiagnostics(s){diagnosticState=s;document.getElementById('diagnosticToggle').textContent=s.active?'Stop diagnostic recording':'Record a five-minute test';document.getElementById('diagnosticStatus').textContent=s.active?`RECORDING locally · ${s.seconds_left}s left · ${(s.bytes/1048576).toFixed(1)} MB`:`Recording off · ${s.reason||'off'}`;}
document.getElementById('diagnosticToggle').onclick=async()=>{try{showDiagnostics(await api('diagnostics',{enabled:!diagnosticState.active}));}catch(e){document.getElementById('diagnosticStatus').textContent=e.message;}};
async function diagnosticCapture(frame,timestamp){
 if(!diagnosticState.active||diagnosticUploading)return;
 diagnosticUploading=true;
 try{await api('diagnostics/frame',{frame,captured_at:timestamp,session:diagnosticState.session});}catch(e){document.getElementById('diagnosticStatus').textContent=e.message;}finally{diagnosticUploading=false;}
}
setInterval(async()=>{try{showDiagnostics(await api('diagnostics'));}catch(e){}},2000);
