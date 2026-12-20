// Download to a private staging directory. Publish only a verified complete model.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const dir=path.resolve(__dirname,'../backend/data/models');
const name='ggml-large-v3.bin';
const target=path.join(dir,name);
const checksum='64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2';
async function install(){
  fs.mkdirSync(dir,{recursive:true});
  const tmp=fs.mkdtempSync(path.join(dir,'.whisper-'));
  try {
    const file=fs.existsSync(target)?target:path.join(tmp,name);
    if(file!==target) execFileSync('curl',['-fsSL','--proto','=https','--retry','2','--max-time','1200',
      '-o',file,'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/'+name],{stdio:'inherit'});
    const hash=crypto.createHash('sha256');
    for await (const data of fs.createReadStream(file)) hash.update(data);
    if(hash.digest('hex')!==checksum) throw Error('Whisper Large-v3 checksum mismatch');
    if(file!==target) fs.linkSync(file,target);
    console.log('Whisper Large-v3 verified and installed.');
  } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
}
install().catch(e=>{console.error(e.message);process.exitCode=1});
