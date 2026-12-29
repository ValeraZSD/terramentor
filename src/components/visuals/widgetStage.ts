import { isStageBuild, stageImports, stageLibrariesOf } from '../../../server/widgetStage.js';
import type { VisualPalette } from './palette';
import { SANDBOX_LOCKDOWN_JS } from './sandboxLockdown';
import { widgetThemeVars } from './widgetTheme';

/**
 * The frame a ```widget build runs in.
 *
 * The builder is asked for the best page it can make and is left alone with it
 * (server/visualContract.js), so this frame changes nothing the build drew: no
 * recolouring, no controls moved. It gives the page the app's colours as
 * variables and tells it when they change, puts the libraries it imports within
 * reach of a frame that can load nothing, and holds the boundary: no network, no
 * nested frame, nothing out of the sandbox but the few messages below.
 *
 * What a rule list used to forbid is looked at instead. A build runs once
 * hidden before anyone sees it (`probeJs`): an error, a blank picture, a
 * control that throws, a shader that does not compile, sideways scroll on a
 * phone and slow frames are found by running it, and go back to the builder in
 * those words.
 *
 * Builds made for the older frame carry no mark and keep it (`buildWidgetDoc`).
 */

export { isStageBuild };

/** Every request but `data:` and `blob:` is refused; the shell's own policy (server/sandboxFrame.js) says the same. */
const STAGE_CSP = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\' blob:; worker-src blob:; '
    + 'style-src \'unsafe-inline\'; img-src data: blob:; media-src data: blob:; font-src data:;">';

const sources = new Map<string, string>();

// One import() per name, spelled out: Vite makes a chunk of each, so a widget
// that uses none of them loads none of them.
async function librarySource(name: string): Promise<string> {
    // Inside a try for the suites that bundle this without the Vite plugin
    // (renderScene3d.ts, loadThree).
    try {
        switch (name) {
            case 'three': return (await import('virtual:stage/three')).default;
            case 'd3': return (await import('virtual:stage/d3')).default;
            case 'katex': return (await import('virtual:stage/katex')).default;
            case 'matter-js': return (await import('virtual:stage/matter-js')).default;
            case 'world': return (await import('virtual:stage/world')).default;
            default: throw new Error(`no stage library "${name}"`);
        }
    } catch (err) {
        throw err instanceof Error ? err : new Error(String(err));
    }
}

/**
 * Load what a build imports, once per session. `buildStageDoc` reads it from
 * here. A library that does not arrive is the connection's doing, in whatever
 * words this browser has for it, and is marked so (`isConnectionFailure`).
 */
export async function loadStage(html: string): Promise<void> {
    if (!isStageBuild(html)) return;
    await Promise.all(stageLibrariesOf(stageImports(html).modules).filter((n) => !sources.has(n))
        .map(async (n) => {
            sources.set(n, await librarySource(n).catch((e: Error) => { throw Object.assign(new Error(e.message), { stale: true }); }));
        }));
}

/**
 * The names a build imports, each made a module of its own over the classic
 * script that carries it. An import map is the only way in: the frame has no
 * address to resolve a name against, and a `blob:` it makes itself is one.
 */
const importMapJs = (modules: string[]) => `(function(){
    var lib=window.__stage||{},map={};
    ${JSON.stringify(modules)}.forEach(function(name){
        var m=lib[name];if(!m)return;
        var at='window.__stage['+JSON.stringify(name)+']';
        var names=Object.keys(m).filter(function(k){return k!=='default'&&/^[A-Za-z_$][\\w$]*$/.test(k);});
        // Under names of their own: d3 exports one called window, and declared here it would hide the real one.
        map[name]=URL.createObjectURL(new Blob(['const m='+at+';export default ("default" in m?m.default:m);'
            +names.map(function(k,i){return 'const _'+i+'=m.'+k+';export{_'+i+' as '+k+'};';}).join('')],{type:'text/javascript'}));
    });
    var s=document.createElement('script');s.type='importmap';s.textContent=JSON.stringify({imports:map});document.head.appendChild(s);
})();`;

/** Storage the frame's origin refuses: kept for the life of the page, so a build that saves a setting does not throw. */
const STORAGE_JS = `['localStorage','sessionStorage'].forEach(function(n){
    var d=new Map();
    var s={getItem:function(k){k=String(k);return d.has(k)?d.get(k):null;},setItem:function(k,v){d.set(String(k),String(v));},
        removeItem:function(k){d.delete(String(k));},clear:function(){d.clear();},key:function(i){return Array.from(d.keys())[i]||null;}};
    Object.defineProperty(s,'length',{get:function(){return d.size;}});
    try{Object.defineProperty(window,n,{value:s,configurable:true});}catch(e){}
});`;

// The study clock counts time while the learner is USING the page, and a
// widget is its own document: its slider drags never reach the app's
// listeners. So the frame says it is being used, at most once a second.
export const FRAME_ACTIVITY_JS = `
    var lastActive=0;
    function active(){var n=Date.now();if(n-lastActive<1000)return;lastActive=n;send('active');}
    ['pointerdown','pointermove','keydown','wheel','input','touchstart'].forEach(function(t){window.addEventListener(t,active,{capture:true,passive:true});});
    window.addEventListener('keydown',function(e){if(e.key==='Escape'&&!e.defaultPrevented)send('escape');});`;

// An answer the learner gave inside the widget (a prediction, a value set, a
// step taken), posted by the build as reportAttempt({ response, measures }).
// Plain data only; the host caps how often and how many. The probe gets a
// silent one, so a build that calls it verifies.
export const FRAME_ATTEMPTS_JS = `
    window.reportAttempt=function(a){
        if(!a||typeof a!=='object')return;
        try{send('attempt',{response:a.response===undefined?null:JSON.parse(JSON.stringify(a.response)),
            measures:a.measures&&typeof a.measures==='object'&&!Array.isArray(a.measures)?JSON.parse(JSON.stringify(a.measures)):null});}catch(e){}
    };`;

/**
 * The theme, as the stage hands it over: the variables, the page's ground and
 * the scheme. Low specificity, so a build with a world of its own wins, except
 * for the variables themselves, which are the app's.
 */
export function stageThemeCss(p: VisualPalette, rootPx: number): string {
    const px = Number.isFinite(rootPx) && rootPx > 0 ? Math.round(rootPx * 100) / 100 : 16;
    return `:root,:root:root{${widgetThemeVars(p)}--w-accent-fg:${p.accentFg};color-scheme:${p.dark ? 'dark' : 'light'};}`
        + `html{font-size:${px}px;background:var(--w-bg);}html,body{margin:0;padding:0;}`
        + 'body{font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--w-fg);}'
        + ':where(input[type=range],input[type=checkbox],input[type=radio],progress){accent-color:var(--w-accent);}';
}

/** A finding about a build that runs: it stutters, or it scrolls sideways on a phone. */
export type ProbeNote = { kind: 'slow' | 'wide'; text: string };

/** What the page checks of a hidden run. `quick` is a stored build being shown again. */
export type StageProbe = 'quick' | 'full' | 'picture';

/** Work per frame, in ms, past which a build is sent back as slow. */
const SLOW_FRAME_MS = 40;

/**
 * The hidden run. It stands in for a person looking: does it draw, does every
 * control work, does it fit a phone. A finding is worded for the builder.
 * `fail` is a build that does not work; `note` is one that works and could be
 * better, worth one correction on a new build and nothing on a stored one.
 */
const probeJs = (probe: StageProbe) => `
    var notes=[],doing='',costs=[],contexts=[];
    // A page that hangs falls silent; one that is only slow, on a busy computer, does not.
    send('alive');setInterval(function(){send('alive');},1000);
    window.reportAttempt=function(){};
    // On a timer: a page in another tab gets no animation frames. What the GPU
    // does is only timed if something waits for it.
    var due=new Map(),running=new Map(),frames=0,timer=0;
    window.requestAnimationFrame=function(cb){due.set(++frames,cb);if(!timer)timer=setTimeout(frame,16);return frames;};
    window.cancelAnimationFrame=function(id){due.delete(id);running.delete(id);};
    function frame(){
        var t=performance.now();
        timer=0;running=due;due=new Map();
        running.forEach(function(cb){try{cb(t);}catch(e){fail(e&&e.message?e.message:e);}});
        if(costs.length<120){contexts.forEach(function(g){try{g.readPixels(0,0,1,1,g.RGBA,g.UNSIGNED_BYTE,new Uint8Array(4));}catch(e){}});costs.push(performance.now()-t);}
    }
    // A drawing buffer is empty again once its frame is over; kept, it can be read.
    var getContext=HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext=function(type,attrs){
        var gl=/webgl/.test(type),c=getContext.call(this,type,gl?Object.assign({},attrs,{preserveDrawingBuffer:true}):attrs);
        if(gl&&!c)no3d=true;
        if(gl&&c&&contexts.indexOf(c)<0)contexts.push(c);
        return c;
    };
    // Its buttons are about to be pressed with nobody there: nothing sounds,
    // and what needs a real press does nothing instead of failing.
    if(window.AudioNode){var connect=AudioNode.prototype.connect;AudioNode.prototype.connect=function(d){
        return d&&this.context&&d===this.context.destination?d:connect.apply(this,arguments);};}
    if(window.speechSynthesis)try{speechSynthesis.speak=function(){};}catch(e){}
    HTMLMediaElement.prototype.play=function(){return Promise.resolve();};
    ['requestFullscreen','requestPointerLock','setPointerCapture','releasePointerCapture'].forEach(function(n){Element.prototype[n]=function(){return Promise.resolve();};});
    // three.js reports a shader that does not compile on the console, and draws nothing.
    var consoleError=console.error;
    console.error=function(){
        var text=Array.prototype.map.call(arguments,String).join(' ');
        if(/WebGLProgram|shader error/i.test(text))fail('a shader does not compile: '+text.replace(/\\s+/g,' ').slice(0,600));
        consoleError.apply(console,arguments);
    };
    function wait(ms){return new Promise(function(r){setTimeout(r,ms);});}
    function shown(el){var r=el.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(el).visibility!=='collapse';}
    function big(el){var r=el.getBoundingClientRect();return r.width*r.height>0.25*innerWidth*Math.min(innerHeight,document.body.scrollHeight||innerHeight);}
    // One flat colour all over: nothing is drawn on it.
    function flat(c){
        try{
            var k=Math.min(1,700/c.width),s=document.createElement('canvas');s.width=Math.max(1,c.width*k);s.height=Math.max(1,c.height*k);
            var x=getContext.call(s,'2d',{willReadFrequently:true});x.drawImage(c,0,0,s.width,s.height);
            var d=x.getImageData(0,0,s.width,s.height).data,other=0;
            for(var i=4;i<d.length&&other<40;i+=4)if(Math.abs(d[i]-d[0])+Math.abs(d[i+1]-d[1])+Math.abs(d[i+2]-d[2])+Math.abs(d[i+3]-d[3])>12)other++;
            return other<40;
        }catch(e){return !c.width||!c.height;}
    }
    function blank(){
        var cs=Array.from(document.querySelectorAll('canvas')).filter(function(c){return shown(c)&&big(c);});
        if(!cs.length||cs.some(function(c){return !flat(c);}))return false;
        return !Array.from(document.querySelectorAll('svg')).some(function(s){return big(s)&&s.querySelectorAll('path,circle,rect,line,polygon,polyline,ellipse,text,image').length>3;});
    }
    function name(el){return '"'+String(el.getAttribute('aria-label')||(el.labels&&el.labels[0]&&el.labels[0].textContent)||el.textContent||el.title||el.id||el.tagName).replace(/\\s+/g,' ').trim().slice(0,40)+'"';}
    function set(el,v){el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));}
    async function exercise(){
        var all=Array.from(document.querySelectorAll('input[type=range],select,button,input[type=checkbox],input[type=radio],[role=button]')).filter(function(el){return shown(el)&&!el.disabled;}).slice(0,16);
        for(var i=0;i<all.length;i++){
            var el=all[i];if(!el.isConnected||!shown(el))continue;
            doing='when '+name(el)+' is used: ';
            if(el.type==='range'){var was=el.value;set(el,el.min===''?0:el.min);await wait(25);set(el,el.max===''?100:el.max);await wait(25);set(el,was);}
            else if(el.tagName==='SELECT'){for(var j=0;j<Math.min(4,el.options.length);j++){set(el,el.options[j].value);await wait(25);}}
            else el.click();
            await wait(25);
        }
        var stage=Array.from(document.querySelectorAll('canvas,svg')).filter(big)[0];
        if(stage){
            doing='when the picture is dragged: ';
            var r=stage.getBoundingClientRect(),at=function(type,x,y){stage.dispatchEvent(new PointerEvent(type,{bubbles:true,cancelable:true,composed:true,pointerId:1,isPrimary:true,pointerType:'mouse',button:type==='pointermove'?-1:0,buttons:type==='pointerup'?0:1,clientX:r.left+r.width*x,clientY:r.top+r.height*y}));};
            at('pointerdown',.5,.5);for(var k=1;k<5;k++){at('pointermove',.5+k*.06,.5+k*.04);await wait(20);}at('pointerup',.74,.66);
        }
        await wait(300);
        doing='';
    }
    // The page as it stands, for a model that can see: its own words and
    // drawings through an SVG image, each canvas by its pixels. A page that
    // cannot be serialised is shown by its largest canvas.
    async function picture(){
        var cs=Array.from(document.querySelectorAll('canvas')),best=cs.filter(shown).sort(function(a,b){return b.width*b.height-a.width*a.height;})[0];
        var w=innerWidth,h=Math.min(1100,Math.max(200,document.body.scrollHeight));
        try{
            var copy=document.documentElement.cloneNode(true),there=Array.from(copy.querySelectorAll('canvas'));
            cs.forEach(function(c,i){var img=document.createElement('img'),r=c.getBoundingClientRect(),to=there[i];
                Array.from(to.attributes).forEach(function(a){if(!/^(?:width|height)$/.test(a.name))img.setAttribute(a.name,a.value);});
                var s=getComputedStyle(c);['position','left','top','display','margin','transform','borderRadius','opacity','zIndex'].forEach(function(k){img.style[k]=s[k];});
                img.src=c.toDataURL('image/png');img.style.width=r.width+'px';img.style.height=r.height+'px';to.replaceWith(img);});
            copy.querySelectorAll('script').forEach(function(s){s.remove();});
            var svg='<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="'+h+'"><foreignObject width="100%" height="100%">'+new XMLSerializer().serializeToString(copy)+'</foreignObject></svg>';
            var img=new Image();
            await new Promise(function(ok,no){img.onload=ok;img.onerror=no;img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);});
            var out=document.createElement('canvas');out.width=w;out.height=h;var x=getContext.call(out,'2d');
            x.fillStyle=getComputedStyle(document.documentElement).getPropertyValue('--w-bg')||'#fff';x.fillRect(0,0,w,h);x.drawImage(img,0,0);
            return out.toDataURL('image/jpeg',.86);
        }catch(e){try{return best?best.toDataURL('image/jpeg',.86):'';}catch(e2){return '';}}
    }
    async function check(){
        await wait(900);
        var b=document.body,h=b?b.scrollHeight:0;
        if(!b||b.children.length===0||h<40)return fail('nothing is drawn: the page has no visible content.');
        for(var t=0;t<4&&blank();t++){if(t===3)return fail('nothing is drawn: the main canvas stays one flat colour, two seconds after the page opened.');await wait(400);}
        ${probe === 'full' ? `await exercise();
        if(blank())return fail('the picture goes blank after its controls are used.');
        var c=costs.slice().sort(function(p,q){return p-q;}),mid=c[c.length>>1]||0;
        if(c.length>5&&mid>${SLOW_FRAME_MS})notes.push({kind:'slow',text:'One frame takes '+Math.round(mid)+' ms of work, so it stutters; it needs to stay under about 10 ms. Do less per frame (fewer or instanced objects, a smaller buffer, work done once), and keep the look.'});
        send('narrow');for(var n=0;n<50&&innerWidth>400;n++)await wait(100);await wait(500);
        var wide=document.documentElement.scrollWidth;
        if(innerWidth<=400&&wide>innerWidth+3){
            var worst=Array.from(document.querySelectorAll('body *')).filter(function(e){return e.getBoundingClientRect().right>innerWidth+3;}).pop();
            notes.push({kind:'wide',text:'On a phone ('+innerWidth+' px wide) the page is '+wide+' px wide and scrolls sideways'+(worst?'; what sticks out is <'+worst.tagName.toLowerCase()+(worst.id?' id="'+worst.id+'"':'')+(typeof worst.className==='string'&&worst.className?' class="'+worst.className+'"':'')+'>':'')+'.'});
        }` : ''}
        // A page that opens with a build-up is pictured once it stands.
        var pic=${probe === 'picture' ? '(await wait(2200),await picture())' : "''"};
        if(!reported){reported=true;send('ok',{h:h,notes:notes,picture:pic});}
    }
    window.addEventListener('load',function(){check().catch(function(e){fail(e&&e.message?e.message:e);});});`;

/** What a shown build does besides itself: says how tall it is and that it is used, and hears the theme change. */
const SHOWN_JS = `${FRAME_ACTIVITY_JS}${FRAME_ATTEMPTS_JS}
    window.addEventListener('message',function(e){
        if(e.source!==host||!e.data||e.data.__widget!==TOKEN||e.data.type!=='theme'||typeof e.data.css!=='string')return;
        var el=document.getElementById('__w-theme');if(el)el.textContent=e.data.css;
        document.documentElement.classList.toggle('dark',!!e.data.dark);
        window.dispatchEvent(new Event('themechange'));
    });
    window.addEventListener('load',function(){
        var report=function(){send('size',{h:document.body?document.body.scrollHeight:0});};
        report();
        if(window.ResizeObserver&&document.body)new ResizeObserver(report).observe(document.body);
    });`;

export function buildStageDoc(
    html: string, token: string,
    { probe, palette, rootPx, libraries }: { probe: StageProbe | false; palette: VisualPalette; rootPx: number; libraries?: (name: string) => string },
): string {
    const { modules } = stageImports(html);
    const source = libraries ?? ((name: string) => {
        const text = sources.get(name);
        if (text === undefined) throw new Error(`the ${name} library is not loaded`);
        return text;
    });
    const script = (code: string) => `<script>${code}</scr` + 'ipt>';
    const harness = `(function(){
    var TOKEN=${JSON.stringify(token)},reported=false,no3d=false${probe ? '' : ",doing=''"};
    // Read before the build runs: a script of its own may call something parent.
    var host=window.parent;
    function send(type,extra){try{host.postMessage(Object.assign({__widget:TOKEN,type:type},extra||{}),'*');}catch(e){}}
    function fail(msg){if(!reported){reported=true;send('error',{message:doing+String(msg),no3d:no3d});}}
    window.onerror=function(msg){
        // The browser's own note that a layout is still settling, not a fault.
        if(/ResizeObserver loop/.test(msg))return true;
        fail(msg);return ${probe ? 'true' : 'false'};
    };
    window.addEventListener('unhandledrejection',function(e){fail(e.reason&&e.reason.message?e.reason.message:String(e.reason));});
    ${STORAGE_JS}
    ${probe ? probeJs(probe) : SHOWN_JS}
})();`;
    // Written before a byte of the build, as in buildWidgetDoc: the policy
    // counts only in <head>, and the import map must stand before the first
    // module of the build is parsed.
    const head = STAGE_CSP + script(SANDBOX_LOCKDOWN_JS)
        + '<meta name="viewport" content="width=device-width">'
        + `<style id="__w-theme">${stageThemeCss(palette, rootPx)}</style>`
        + script(harness)
        + stageLibrariesOf(modules).map((n) => script(source(n))).join('')
        + (modules.length ? script(importMapJs(modules)) : '');
    return `<!doctype html><html${palette.dark ? ' class="dark"' : ''}><head>${head}</head>${html.replace(/^\uFEFF/, '')}`;
}

/**
 * Whether a build has to be opened again to follow a theme change: it paints
 * by script and never listens for one. What is drawn by CSS follows by itself.
 */
export const needsReopenForTheme = (html: string) => !/themechange/.test(html) && /<canvas|getContext|createElement\(\s*['"]canvas|\bTHREE\b|--w-[a-z]+['"`]/.test(html);
