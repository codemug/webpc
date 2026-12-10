import{setupApp}from'./common.mjs';
import{pickFile}from'../files/picker.mjs';
import{createPlaylist,addItems,nextIndex,prevIndex,advance,removeAt,mediaKind}from'../media/playlist.mjs';
import{fallbackReason}from'../media/fallback.mjs';
import{createEngine}from'../media/engine.mjs';
const stage=document.getElementById('media-stage'),video=document.getElementById('media-video'),titleEl=document.getElementById('media-title'),statusEl=document.getElementById('media-status');
const playBtn=document.getElementById('media-play'),prevBtn=document.getElementById('media-prev'),nextBtn=document.getElementById('media-next'),repeatBtn=document.getElementById('media-repeat'),seek=document.getElementById('media-seek'),timeEl=document.getElementById('media-time'),durEl=document.getElementById('media-duration'),muteBtn=document.getElementById('media-mute'),vol=document.getElementById('media-volume'),fsBtn=document.getElementById('media-fullscreen');
const input=document.getElementById('media-input'),listEl=document.getElementById('media-list'),canvas=document.getElementById('media-canvas');
const playlist=createPlaylist();
const esc=text=>text.replace(/[&<>"']/g,character=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
const fmt=seconds=>{const s=Math.max(0,Math.floor(seconds||0));return`${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`;};
function status(text,error=false){statusEl.textContent=text;statusEl.dataset.error=error;}

function renderList(){
 listEl.innerHTML=playlist.items.map((item,i)=>`<li data-i="${i}" tabindex="0"${i===playlist.index?' class="sel"':''}><span class="mp-name">${esc(item.name)}</span><span class="mp-kind">${item.kind}</span><button type="button" class="mp-remove" data-i="${i}" aria-label="Remove ${esc(item.name)}">×</button></li>`).join('');
 prevBtn.disabled=nextBtn.disabled=!playlist.items.length;
}

// The browser plays what it can; files it cannot (fallback.mjs, or a MediaError) play in
// libmedia's AVPlayer. item.reason caches why an item needs AVPlayer ('' when it does not).
let loadedIndex=-1,loadToken=0;
async function load(index,play=true){
 const item=playlist.items[index];
 if(!item)return;
 const token=++loadToken;
 playlist.index=index;
 loadedIndex=index;
 titleEl.textContent=item.name;
 stage.classList.toggle('audio',item.kind==='audio');
 renderList();
 if('mediaSession'in navigator)try{navigator.mediaSession.metadata=new MediaMetadata({title:item.name,artist:'WebPC'});}catch{}
 try{if(item.reason===undefined)item.reason=(await fallbackReason(item.blob instanceof File?item.blob:new File([item.blob],item.name)))||'';}catch{item.reason='';}
 if(token!==loadToken)return;
 if(item.reason)status(`Playing ${item.name} with the built-in decoders (${item.reason==='container'?'this file type':`${item.reason} audio`} is not supported by the browser).`);
 try{await engine.load(item,!!item.reason,play);}
 // AVPlayer's own error text is a log line; keep it for the console, say what happened here.
 catch(error){if(token!==loadToken)return;console.warn('Media Player: libmedia could not open',item.name,error);failed(item,'neither the browser nor the built-in decoders can open this file');}
}
// A file neither engine could play: say so and move on, as before.
function failed(item,why){
 const message=`Could not play "${item.name}": ${why}; skipped.`;
 status(message,true);
 const i=nextIndex(playlist);
 if(i!==playlist.index)load(i);
 else status(`${message} Nothing else to try.`,true);
}

function addEntries(entries,autoload=true){
 for(const entry of entries)entry.url=URL.createObjectURL(entry.blob);
 const wasEmpty=!playlist.items.length;
 addItems(playlist,entries);
 renderList();
 if(wasEmpty&&autoload)load(0,false); // No autoplay: file-input change is not a user gesture, so play() would be blocked by the real-browser autoplay policy.
 else status(`Added ${entries.length} ${entries.length===1?'item':'items'} to the playlist.`);
}

async function addFromFiles(fileList){
 const entries=[],rejected=[];
 for(const file of[...fileList]){
  const kind=mediaKind(file.name,file.type);
  if(!kind){rejected.push(file.name);continue;}
  entries.push({name:file.name,kind,blob:file});
 }
 if(rejected.length)status(`Skipped (not audio or video): ${rejected.join(', ')}`,true);
 if(entries.length)addEntries(entries);
}

function doNext(){
 const i=nextIndex(playlist);
 if(i>=0&&i!==playlist.index)load(i);
}
function doPrev(){
 const i=prevIndex(playlist);
 if(i>=0)load(i);
}
function toggle(){
 if(!playlist.items.length){status('The playlist is empty. Open audio or video first.',true);return;}
 if(loadedIndex!==playlist.index){load(playlist.index);return;}
 if(engine.paused)Promise.resolve(engine.play()).catch(()=>{});
 else engine.pause();
}

const engine=createEngine({video,canvas,on:{
 time(){seek.max=engine.duration||1;seek.value=engine.currentTime;timeEl.textContent=fmt(engine.currentTime);},
 meta(){seek.max=engine.duration||1;durEl.textContent=fmt(engine.duration);},
 play(){playBtn.textContent='⏸ Pause';},
 pause(){playBtn.textContent='▶ Play';},
 ended(){
  const i=advance(playlist);
  if(i!==playlist.index)load(i);
  else if(playlist.repeat==='one')load(i);
 },
 // A browser error retries the item in AVPlayer once; an AVPlayer error skips it.
 error(why,native){
  const item=playlist.items[playlist.index];
  if(!item)return;
  if(native&&!item.reason){item.reason='error';status(`The browser could not play ${item.name} (${why}); trying the built-in decoders.`);load(playlist.index);return;}
  failed(item,why);
 },
}});

function setVolume(value,save=true){
 value=Math.min(1,Math.max(0,value));
 engine.volume=value;vol.value=value;
 if(save)try{localStorage.setItem('pc:media:volume',String(value));}catch{}
}
vol.addEventListener('input',()=>setVolume(parseFloat(vol.value)));
const toggleMute=()=>{engine.muted=!engine.muted;muteBtn.textContent=engine.muted?'Unmute':'Mute';};
muteBtn.addEventListener('click',toggleMute);
function toggleFullscreen(){
 if(document.fullscreenElement)document.exitFullscreen();
 else stage.requestFullscreen?.();
}
fsBtn.addEventListener('click',toggleFullscreen);
playBtn.addEventListener('click',toggle);
prevBtn.addEventListener('click',doPrev);
nextBtn.addEventListener('click',doNext);
repeatBtn.addEventListener('click',()=>{
 playlist.repeat=playlist.repeat==='off'?'all':playlist.repeat==='all'?'one':'off';
 repeatBtn.textContent=`↻ ${playlist.repeat}`;
 repeatBtn.setAttribute('aria-label',`Repeat ${playlist.repeat}`);
});
seek.addEventListener('input',()=>{engine.currentTime=parseFloat(seek.value);});
listEl.addEventListener('click',event=>{
 const remove=event.target.closest('.mp-remove');
 if(remove){
  const i=Number(remove.dataset.i);
  const removed=playlist.items[i];
  if(removed?.url)URL.revokeObjectURL(removed.url);
  const wasCurrent=i===playlist.index;
  removeAt(playlist,i);
  renderList();
  if(wasCurrent){
   if(playlist.index<0){loadedIndex=-1;engine.clear();titleEl.textContent='Nothing playing';}
   else load(playlist.index);
  }
  return;
 }
 const row=event.target.closest('li[data-i]');
 if(row)load(Number(row.dataset.i));
});
input.addEventListener('change',()=>{addFromFiles(input.files);input.value='';});
document.getElementById('media-open').addEventListener('click',()=>input.click());
document.getElementById('media-main').addEventListener('dragover',event=>event.preventDefault());
document.getElementById('media-main').addEventListener('drop',event=>{event.preventDefault();addFromFiles(event.dataTransfer.files);});

// Open from Files: the shared picker over the Files app's storage (read-only).
document.getElementById('media-open-files').addEventListener('click',async()=>{
 try{
  const picked=await pickFile({accept:input.accept,title:'Open from Files'}); // the same list as Open… (the page's file input)
  if(!picked)return;
  const kind=mediaKind(picked.name);
  if(!kind){status(`"${picked.name}" is not audio or video.`,true);return;}
  const position=playlist.items.length;
  addEntries([{name:picked.name,kind,blob:new Blob([picked.bytes])}]);
  load(position);
 }catch(error){status(error.message,true);}
});

document.addEventListener('keydown',event=>{
 if(event.target.matches('input,button,textarea,select,[contenteditable]'))return;
 if(event.key===' '){event.preventDefault();toggle();}
 else if(event.key==='ArrowLeft'){event.preventDefault();engine.currentTime=Math.max(0,engine.currentTime-5);}
 else if(event.key==='ArrowRight'){event.preventDefault();engine.currentTime=Math.min(engine.duration||0,engine.currentTime+5);}
 else if(event.key==='ArrowUp'){event.preventDefault();setVolume(engine.volume+0.05);}
 else if(event.key==='ArrowDown'){event.preventDefault();setVolume(engine.volume-0.05);}
 else if(event.key==='n'||event.key==='N')doNext();
 else if(event.key==='p'||event.key==='P')doPrev();
 else if(event.key==='m'||event.key==='M')toggleMute();
 else if(event.key==='f'||event.key==='F')toggleFullscreen();
});

// The desktop only hides closed windows, so closing must pause playback.
window.pcBeforeClose=()=>{engine.pause();return true;};
window.addEventListener('pagehide',()=>engine.pause());
if('mediaSession'in navigator)for(const[action,handler]of[['play',()=>Promise.resolve(engine.play()).catch(()=>{})],['pause',()=>engine.pause()],['previoustrack',doPrev],['nexttrack',doNext]])try{navigator.mediaSession.setActionHandler(action,handler);}catch{}

// The surface the WebPC Agent's media pack drives (agent/apps/media/tools.js), whichever engine plays.
window.webpcMedia={
 // Add a file to the playlist and play it, like Open from Files.
 async openBytes(name,bytes,play=true){
  const kind=mediaKind(name);
  if(!kind)throw new Error(`"${name}" is not audio or video`);
  const position=playlist.items.length;
  addEntries([{name,kind,blob:new Blob([bytes])}],false);
  await load(position,play);
  return{name,kind};
 },
 play:()=>Promise.resolve(engine.play()),
 pause:()=>Promise.resolve(engine.pause()),
 seek:seconds=>engine.seek(seconds),
 state:()=>({title:titleEl.textContent,playing:!engine.paused,time:engine.currentTime,duration:Number.isFinite(engine.duration)?engine.duration:null,volume:engine.volume,muted:engine.muted,engine:engine.mode}),
};

let savedVolume=NaN;try{savedVolume=parseFloat(localStorage.getItem('pc:media:volume'));}catch{}
setVolume(Number.isFinite(savedVolume)?savedVolume:0.8,false);
setupApp('media');
status('Ready. Open audio or video, or drop files here.');
renderList();
