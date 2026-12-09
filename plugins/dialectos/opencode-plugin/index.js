// Staged OpenCode plugin wrapper. Not published.
const VERIFY_AND_LAUNCH_MCP =
  "(async()=>{const{createHash}=await import('node:crypto'),fs=await import('node:fs'),os=await import('node:os'),path=await import('node:path'),{spawnSync}=await import('node:child_process'),url='https://github.com/KyaniteLabs/DialectOS/releases/download/v0.3.2/dialectos-mcp-0.3.2.tgz',want='0f9933a94cadc00b0e92aa4db2b8e1990924124db4bc73842fdde3d4dc88fc2f',xdg=process.env.XDG_CACHE_HOME||'',dir=path.join(path.isAbsolute(xdg)?xdg:path.join(os.homedir(),'.cache'),'dialectos'),tgz=path.join(dir,'dialectos-mcp-0.3.2.tgz'),sha=(b)=>createHash('sha256').update(b).digest('hex');fs.mkdirSync(dir,{recursive:true,mode:0o700});let st;try{st=fs.lstatSync(tgz)}catch{}let ok=false;if(st){if(st.isFile()&&sha(fs.readFileSync(tgz))===want){ok=true}else{fs.unlinkSync(tgz)}}if(!ok){const res=await fetch(url);if(!res.ok)throw new Error('download failed: '+res.status);const buf=Buffer.from(await res.arrayBuffer()),got=sha(buf);if(got!==want)throw new Error('sha256 mismatch: expected '+want+', got '+got);const td=fs.mkdtempSync(path.join(dir,'.dl-')),tf=path.join(td,'dialectos-mcp-0.3.2.tgz');try{fs.writeFileSync(tf,buf,{flag:'wx',mode:0o600});fs.renameSync(tf,tgz)}finally{fs.rmSync(td,{recursive:true,force:true})}}if(!fs.lstatSync(tgz).isFile()||sha(fs.readFileSync(tgz))!==want)throw new Error('sha256 verification failed');const r=spawnSync('pnpm',['dlx',tgz],{stdio:'inherit'});if(r.error)throw r.error;process.exit(r.status??1)})().catch((e)=>{console.error(e);process.exit(1)})";

export default {
  id: 'dialectos',
  name: 'DialectOS',
  mcp: {
    command: 'node',
    args: ['-e', VERIFY_AND_LAUNCH_MCP],
  },
};
