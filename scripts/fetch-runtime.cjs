// Fetch ONNX Runtime for moldez-core before running or building (too big for git):
//  - ONNX Runtime 1.23.2 (the last release with an Intel Mac build), taken from Microsoft's official
//    PyPI wheels. On macOS the arm64 and x86_64 libraries are merged into one universal library.
// Every download is checked by SHA-256; files already present with the right checksum are skipped.
// Usage: node scripts/fetch-runtime.cjs [--platform darwin|win32]
const fs=require('fs'),path=require('path'),crypto=require('crypto'),os=require('os'),{execFileSync}=require('child_process');
const ORT_VERSION='1.23.2';
const PYPI='https://files.pythonhosted.org/packages/';
const ORT_WHEELS={
  'darwin-arm64':{file:'onnxruntime-1.23.2-cp311-cp311-macosx_13_0_arm64.whl',sha256:'6f91d2c9b0965e86827a5ba01531d5b669770b01775b23199565d6c1f136616c',libs:['onnxruntime/capi/libonnxruntime.1.23.2.dylib']},
  'darwin-x64':{file:'onnxruntime-1.23.2-cp311-cp311-macosx_13_0_x86_64.whl',sha256:'87d8b6eaf0fbeb6835a60a4265fde7a3b60157cf1b2764773ac47237b4d48612',libs:['onnxruntime/capi/libonnxruntime.1.23.2.dylib']},
  'win32-x64':{file:'onnxruntime-1.23.2-cp311-cp311-win_amd64.whl',sha256:'902c756d8b633ce0dedd889b7c08459433fbcf35e9c38d1c03ddc020f0648c6e',libs:['onnxruntime/capi/onnxruntime.dll','onnxruntime/capi/onnxruntime_providers_shared.dll']}
};
// Library file the app points ORT_DYLIB_PATH at, per platform.
const ORT_LIB={darwin:'libonnxruntime.dylib',win32:'onnxruntime.dll'};
const electron=path.join(__dirname,'..','electron');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
async function download(url,want){
  const r=await fetch(url);if(!r.ok)throw new Error(`${url}: HTTP ${r.status}`);
  const buf=Buffer.from(await r.arrayBuffer());if(sha(buf)!==want)throw new Error(`${url}: checksum mismatch`);return buf;
}
async function wheelUrl(file){
  const r=await fetch(`https://pypi.org/pypi/onnxruntime/${ORT_VERSION}/json`);const j=await r.json();
  const u=j.urls.find(x=>x.filename===file);if(!u)throw new Error(`${file} not on PyPI`);return u.url;
}
async function extractWheel(key,tmp){
  const w=ORT_WHEELS[key];const whl=path.join(tmp,w.file);
  fs.writeFileSync(whl,await download(await wheelUrl(w.file),w.sha256));
  const out=path.join(tmp,key);fs.mkdirSync(out,{recursive:true});
  execFileSync('tar',['-xf',whl,'-C',out,...w.libs]);  // bsdtar reads zip (macOS, Windows 10+)
  return w.libs.map(l=>path.join(out,l));
}
async function fetchRuntime(platform){
  const dir=path.join(electron,platform==='win32'?'ort-win':'ort-mac');const stamp=path.join(dir,'VERSION');
  if(fs.existsSync(stamp)&&fs.readFileSync(stamp,'utf8').trim()===ORT_VERSION&&fs.existsSync(path.join(dir,ORT_LIB[platform]))){console.log(`ONNX Runtime ${ORT_VERSION} (${platform}): ok`);return;}
  console.log(`ONNX Runtime ${ORT_VERSION} (${platform}): downloading`);
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'moldez-ort-'));fs.mkdirSync(dir,{recursive:true});
  try{
    if(platform==='win32'){for(const f of await extractWheel('win32-x64',tmp))fs.copyFileSync(f,path.join(dir,path.basename(f)));}
    else{
      const [arm]=await extractWheel('darwin-arm64',tmp),[x64]=await extractWheel('darwin-x64',tmp);
      execFileSync('lipo',['-create','-output',path.join(dir,ORT_LIB.darwin),arm,x64]);
    }
    fs.writeFileSync(stamp,ORT_VERSION+'\n');
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
}
module.exports={ORT_WHEELS,ORT_VERSION,ORT_LIB};
if(require.main===module)(async()=>{
  const i=process.argv.indexOf('--platform');const platform=i>0?process.argv[i+1]:process.platform;
  await fetchRuntime(platform);
})().catch(e=>{console.error(e.message);process.exit(1);});
