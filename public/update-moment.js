// The screen an update is installed behind, and the wave that takes it away.
//
// "Restart now" ends the server the page came from, and the page has to be
// loaded again to run the new version. This draws one film over all of that:
// it covers the page, plays for as long as the restart
// takes, is carried over the reload, and leaves as a wave with the updated app
// behind it. src/utils/updateMoment.ts asks the questions (is the server back,
// is the new build here); this only draws.
//
// One file in three places, so the picture cannot differ between them:
//   - the page that pressed the button (updateMoment.ts loads it),
//   - the page that comes after the reload: public/theme-boot.js loads it when
//     this tab's record says an update is under way, before the first paint,
//   - a worker, which draws while the page's own thread is busy starting.
// A frame is a function of how far into the film it is and nothing else, so the
// second page starts on the very picture the first one ended on. The record
// lives in sessionStorage: another tab, or the app opened the next day, never
// starts in the middle of it.
//
// A plain file, not a module and not inline: it runs before the app's own code,
// and the page's CSP allows only scripts from the origin. Without WebGL, or
// with motion switched off in Settings, a still page in the same colours fades
// in and out instead.
(function () {
    'use strict';
    var SELF = '/update-moment.js';
    var KEY = 'terramentor:update-moment';
    /** An update takes minutes at most; an older record is one nobody finished. */
    var STALE_MS = 15 * 60 * 1000;
    /** Loads one update may take before the film gives up rather than loop. */
    var MOST_LOADS = 3;
    /** The longest the new page may keep the film up. */
    var NEW_PAGE_CAP_MS = 30000;
    var MOST_DPR = 1.5, MOST_PIXELS = 1.6e6;

    // --- the film -------------------------------------------------------------

    var Scene;
    /** A canvas to paint a texture on, in the page or in the worker. */
    function surface() { return typeof document === 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas'); }

    // TIDE: the sea comes in, you wait just under its surface, then one wave breaks across the screen and leaves the app behind it.
    (function () {
      'use strict';
      var ENTER = 1.05, LEAVE = 1.45;

      var FRAG = [
        'precision highp float;',
        'uniform vec2 R;uniform vec4 oA,oB,oC,oD;uniform vec2 oE;uniform float t,d,lt,pxl,sz,wd;uniform vec2 D,P;',
        'uniform vec3 E;',                      // enter: water level, slosh, slosh phase
        'uniform vec4 K;',                      // the mark on its spring: offset, tilt, stretch, how much it wobbles
        'uniform vec4 G,H;',                    // leave: front, back, squeeze, edge | gather, curl, pull, exit
        'uniform vec3 cDeep,cMid,cDark,cSky,cSun,cGlow,cMark;',
        'uniform sampler2D W,F,M;',
        'float ss(float a,float b,float x){x=clamp((x-a)/(b-a),0.,1.);return x*x*(3.-2.*x);}',
        'vec3 hash(vec2 p){vec3 q=fract(p.xyx*vec3(.1031,.1030,.0973));q+=dot(q,q.yxz+33.33);return fract((q.xxy+q.yzz)*q.zyx);}',
        // drifting motes, one possible in each cell
        'float motes(vec2 p,float n,vec2 o,float soft){vec2 q=p*n+o,c=floor(q);vec3 h=hash(c);if(h.z<.55)return 0.;',
        ' vec2 e=q-c-.5-(h.xy-.5)*.5+.1*sin(t*(.2+h.x*.2)+h.yz*40.);float s=.018+.05*h.x*h.x;',
        ' return ss(s+soft,s*.3,length(e))*(.35+.65*h.y)*(.7+.3*sin(t*(.4+h.y*.5)+h.x*50.));}',
        // the place: clear water seen from just under the surface. p.y 0..1 up the screen
        'vec3 mv=vec3(0.);vec3 sea(vec2 p,float mk){float y=clamp(p.y,-.05,1.12),x=p.x;',
        ' float quiet=1.-.8*ss(.17,.06,abs(y-P.y));',
        ' vec3 v=mix(cDeep,cMid,ss(-.1,.95,y));',
        ' float vy=(y-.5)*1.3+.022*sin(t*.47);vec3 r=vec3(x*1.3*wd+.02*sin(t*.36),vy*.81+.58,.81-vy*.58);vec3 col=v;',
        ' if(r.y>.1){float inv=1./r.y;vec2 w=r.xz*inv*(.6+.4*wd);',
        '  vec4 w1=texture2D(W,w*.2+oA.xy),w2=texture2D(W,w*.47+oA.zw),w3=texture2D(W,w*1.15+oC.zw);',
        '  float near=exp(-(inv-.8)*1.1);',
        '  vec2 g=(w1.rg-.5)*.44+(w2.rg-.5)*.34+(w3.rg-.5)*.22*near;',
        '  vec2 a=(r.xz*inversesqrt(dot(r,r))+g)*1.33;float m=dot(a,a),win=ss(1.06,.88,m);',
        '  vec2 s=a+(w3.rg-.5)*.3-vec2(-.1,.6);float q=dot(s,s),web=min(w1.a*1.3,w2.a+.15)*.8+w3.a*.3;',
        '  vec3 sky=mix(cGlow*.85,cSky,ss(.1,.9,.5+g.y*1.9+g.x*.9))*(.5+.35*m+.17*lt)+cSun*(1.3*exp(-q*30.)+.5*exp(-q*3.5)+web*.8);',
        '  sky*=mix(.3,1.,lt);vec3 under=mix(cDark,cMid,clamp(.4+1.3*g.x+1.1*g.y,0.,1.))+cGlow*web*mix(.34,.45,lt);',
        '  col=mix(v,mix(under,sky,win),near*ss(.1,.3,r.y)*mix(quiet,1.,near));}',
        // shafts of light
        ' float dy=1.3-y,k=(x+.09)/dy;',
        ' float b=texture2D(W,vec2(k*.3+oB.x,oB.y)).b,b2=texture2D(W,vec2(k*.9+oB.z,oB.w)).b;',
        ' float ray=ss(.45,.8,b*.6+b2*.4)*ss(.05,.8,y)*(.3+.7*quiet);',
        ' col+=(cGlow+cSun*.12)*ray*(lt>.5?.3:.34)*(1.-.4*ss(.7,1.1,y));',
        ' float mo=motes(p,11.,oE,.03)+motes(p+.37,6.,oE*.6,.05)*.45;col+=(cGlow+cSun*.4)*mo*quiet*(.25+.75*y)*.6;',
        // the mark, resting in it
        ' vec2 u=(p+mv.xy-vec2(0.,P.x+K.x))/sz;float an=.03*sin(t*.31)+mv.z+K.y;u.y-=.035*sin(t*.42);u*=vec2(1.+K.z,1.-K.z);u+=vec2(-u.y,u.x)*an;',
        ' if(mk>0.&&max(abs(u.x),abs(u.y))<1.3){vec2 g=texture2D(W,p*.55+oC.xy).rg-.5;u+=g*(.075+.2*K.w);vec2 q=u*.5+.5;',
        '  vec4 m=texture2D(M,q);float up=texture2D(M,q+vec2(-.012,.016)).r;',
        '  float c=min(texture2D(W,p*.8+oC.zw).a,texture2D(W,p*.95+oD.xy).a);',
        '  float f=ss(-.9,.7,u.y);col=mix(col,mix(cMid*(.6+.4*lt),col,.2),ss(1.28,.45,length(u))*mk*(lt>.5?.35:.8));',
        '  col*=1.-(lt>.5?.10:.22)*m.b*mk;col+=cGlow*m.g*mk*(lt>.5?-.0:.2);',
        '  vec3 ink=mix(mix(cSky,cMark*1.05,.35+.65*f)+cSun*c*.8,mix(cMark,cGlow,.06-.06*f+c*.16),lt)+cGlow*clamp(m.r-up,0.,1.)*.4;',
        '  col=mix(col,ink,m.r*mk*mix(.8+.2*f,1.,lt));}',
        ' return col;}',
        'vec4 over(vec4 a,vec4 b){return a+b*(1.-a.a);}',
        'vec3 tone(vec3 c){c=mix(c,1.-.25*exp((.75-c)*4.),step(.75,c));return pow(max(c,0.),vec3(.4545));}',
        'vec4 ink(vec3 c,float a){a=clamp(a,0.,1.);return vec4(tone(c)*a,a);}',

        // ACT 1. The water comes up
        '#if ACT==1',
        'vec4 enter(vec2 p){vec4 o=vec4(0.);',
        ' float n=texture2D(W,vec2(p.x*.5+t*.12,.2+t*.1)).b-.5;',
        ' float n2=texture2D(W,vec2(p.x*1.3-t*.2,.7+t*.16)).b-.5,wv=E.y*(sin(p.x*4.2+E.z)+.45*sin(p.x*9.-E.z*1.4)+2.*n+1.1*n2);',
        ' float Y=E.x+wv,s=Y-p.y,Y2=Y+.05*ss(0.,.05,E.y)*(1.+sin(p.x*6.-E.z*1.7+1.))+.006,s2=Y2-p.y;',
        ' if(s2>0.){float sh=texture2D(W,vec2(p.x*.6,s2*2.5)+oA.xy).b;',
        '  o=over(ink(mix(cMid,cSky,sh),.74*ss(0.,2.*pxl,s2)),o);o=over(ink(cSun,.38*ss(.3,.8,sh)*ss(.014,0.,abs(s2-.007))),o);}',
        ' if(s>0.){vec2 q=p+vec2(0.,max(0.,1.14-E.x-wv*.4));mv=vec3(p-q,0.);float near=exp(-s*s*160.);',
        '  vec2 g=texture2D(W,p*.7-vec2(0.,t*.35)).rg-.5;vec3 c=sea(q+g*.12*E.y/.05*near,1.);',
        '  float bu=motes(p+g*.03,16.,vec2(0.,-t*9.),.03)*ss(.4,.05,s)*ss(1.,.6,t);',
        '  c+=cSun*bu*.7+cGlow*near*.18;c=mix(c,cDark,.35*exp(-s*70.)*ss(1.,.8,t));',
        '  float lc=max(texture2D(F,vec2(p.x*1.4+t*.1,s*1.6+t*.35)).r,texture2D(F,vec2(p.x*3.7-t*.1,s*3.+t*.5)).r*.92);c=mix(c,mix(cGlow,cSun,.45+.6*lc),ss(.78,1.2,lc*.62+.62*exp(-s*17.))*ss(1.02,.75,t)*.95);',
        '  o=over(ink(c,ss(0.,2.*pxl,s)*mix(.86,1.,ss(0.,.035,s))),o);}',
        ' return o;}',

        '#endif',
        '#if ACT==3',
        // ACT 3. s runs with the wave, q along its crest
        'float edge(vec2 u){return texture2D(W,vec2(u.x*.62,u.y*.3-d*.06)+.13).b*.7+texture2D(W,vec2(u.x*1.7,u.y*.8+d*.05)+.6).b*.3;}',
        'vec4 leave(vec2 p){vec2 pc=p-vec2(0.,.5);float s=dot(pc,D),q=dot(pc,vec2(-D.y,D.x));',
        ' float gt=H.x,cu=H.y;vec4 n=texture2D(W,vec2(q*.33+d*.05,.31+d*.09));',
        ' float bend=gt*(.10*sin(q*2.6+.7)-.16*q*q+(n.b-.5)*.10);float z=G.x+bend-s+gt*.05*(texture2D(F,vec2(q*1.3,d*.12)).g-.5);',
        ' vec4 o=vec4(0.);',
        // ahead of the wave: the water waited in, drawn towards it and darker at its foot
        ' if(z<=.06){float nr=exp(min(z,0.)*2.2);vec2 g=texture2D(W,p*.6-D*d*.5).rg-.5;',
        '  vec2 dr=D*H.z*(.05+.3*nr)+g*.12*H.z*nr;float nm=exp(min(G.x-(P.x-.5)*D.y,0.)*2.2);mv=vec3(D*H.z*(.03+.22*nm)-dr,-.5*H.z*nm);',
            '  vec3 c=sea(p+dr,1.);c+=cGlow*max(0.,g.y+g.x)*nr*H.z*.5;',
        '  o=ink(mix(c,cDark*mix(.45,.8,lt),.6*exp(min(z,0.)*9.)*ss(0.,.15,d)),1.);}',
        ' float fw=.02+gt*(.05+.19*cu)*(1.+.35*sin(q*1.9+.5));',
        ' float jag=texture2D(F,vec2(q*1.1,d*.22)).g-.5,jg2=(texture2D(W,vec2(q*1.9+.3,z*.5+d*.2)).b-.5)*.9+(texture2D(F,vec2(q*6.,z*3.+d*.3)).g-.5)*.26;',
        ' float ov=cu*(.2+.17*sin(q*2.1+1.9)+jag*.35+jg2*.55);',
        ' float lip=fw*(1.-ov),k=z-lip;',        // k: distance behind the lip edge
        ' float back=s-G.y-gt*(.08*sin(q*3.1+2.)+.05*sin(q*7.3-1.));',
        ' if(z>0.&&back>-.75){',
        '  float s0=G.w-z*G.z;vec2 g=(texture2D(W,vec2(q*.42,z*.95-d*.22)+oC.xy).rg-.5)*gt;',
        '  vec2 p0=p+D*(s0-s)+g*.16;vec3 c=sea(p0,0.);',
        '  float th=clamp(back/.62,-.5,1.);',     // how much water is left here
        '  float swell=gt*ss(.0,.10,k)*ss(.62,.05,k);',
        '  c=mix(c,cMid*.9+cGlow*.12,gt*.45);c*=1.-.35*gt*ss(.05,.4,k)*(1.-lt*.5);',
        '  c+=cGlow*max(0.,g.y*1.6+g.x)*gt*.55;',
        // the thin lit lip
        '  c+=(cGlow*.75+cSun*.25)*gt*exp(-max(k,0.)*(15.-3.*cu))*(.75+jg2);',
        '  if(k<0.){float f=clamp(z/max(lip,.001),0.,1.);', // the hollow face under it
        '   float st=texture2D(W,vec2(q*1.5+f*.12,f*.16-d*.55)).b;',
        '   st=.5+(st-.5)*1.3+(texture2D(W,vec2(q*4.5-f*.2,f*.3-d*.7)).b-.5)*.9;vec3 fc=mix(mix(cMid*.75,cDark,ss(0.,.25,f)),cGlow*.95,ss(.12,.95,f)*clamp(.15+1.15*st,0.,1.2));fc+=cSun*ss(.72,1.1,st)*f*.4;',
        '   fc*=1.-.72*cu*exp(k*22.);c=mix(c,fc,gt*ss(0.,.012,-k)*ss(0.,.4,gt));}',
        '  float a=1.;',
        '  float fo=texture2D(F,vec2(q*1.5,s*.95)+g*.08).r,fb=texture2D(F,vec2(q*4.3,s*2.9-d*.2)+g*.1+.4).r;',
        '  float lace=max(fo,fb*.9),fm=gt*(ss(.007,.0,abs(k-.003))*(.4+.6*cu)+cu*ss(.21,.02,k)*step(0.,k)*(.26+.5*ss(.004,.05,k))+ss(.05,0.,z)*.85);',
        '  float fk=clamp(ss(1.02-fm,1.3-fm,lace+.28),0.,1.)*min(fm*2.,1.);',
        '  float vol=.42+.75*ss(.25,.95,lace)*(.6+.4*fb)+.5*ss(.012,.0,abs(k-.004))-.3*ss(.05,.16,k);',
        '  c=mix(c,mix(cGlow*.75,cSun,clamp(vol,0.,1.)),fk*step(0.,k)+fk*step(k,0.)*.95);',
        '  c=mix(cSun*.92,c,mix(1.,ss(.004,.026,z),gt));',
        // its back edge: a line of foam breaking up, and the app clear behind it
        '  if(back<.3){float hole=edge(vec2(q,s)),e=back+(hole-.5)*.16+.06;',
        '   float tr=max(fo,fb*.95),fr2=ss(.13,.0,e),br=ss(.62,.95,tr+.62*ss(-.03,.1,e));',
        '   a=ss(-.004,.012,e)*mix(1.,br,ss(.07,.0,e));',
        '   c=mix(c,mix(cGlow*.8,cSun,.35+.65*tr),fr2*ss(.3,.75,tr+.25*fr2));}',
        '  o=over(ink(c,a*ss(0.,.004+.03*gt*(1.-lace),z)),o);',
            // the shade it throws on the page: white foam on a white page has no edge without it
            '  if(back<.12)o=over(o,ink(mix(cDeep*.3,cMark*.5,lt),gt*mix(.5,.34,lt)*exp(-abs(back)*22.)*ss(0.,.03,z)));}',
        // spray thrown ahead of the lip
        ' if(cu>0.&&abs(z-.02)<.2){float sp=0.;vec2 sq=vec2(q,z);',
        '  sp+=motes(sq,15.,vec2(d*.6,d*3.),.02)*1.6;sp+=motes(sq+.3,27.,vec2(-d*.5,d*4.5),.03);',
        '  o=over(ink(cSun,sp*cu*ss(-.16,.02,z)*ss(.2,.06,z)),o);}',
        ' return o;}',
        '#endif',
        'void main(){vec2 p=vec2(gl_FragCoord.x-.5*R.x,gl_FragCoord.y)/R.y;',
        '#if ACT==1',' vec4 o=enter(p);','#elif ACT==2',' vec4 o=ink(sea(p,1.),1.);','#else',' vec4 o=leave(p)*H.w;','#endif',
        ' float n=fract(52.98*fract(dot(gl_FragCoord.xy,vec2(.06711,.00584))))-.5;',
        ' gl_FragColor=vec4(clamp(o.rgb+n*.006*o.a,0.,1.)*1.,clamp(o.a,0.,1.));}'
      ].join('\n');

      function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
      function ss(a, b, x) { x = clamp((x - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); }
      function fr(x) { return x - Math.floor(x); }
      var HT = new Float32Array(4096);
      for (var hi = 0; hi < 4096; hi++) HT[hi] = fr(Math.sin(hi * 127.1 + 11.7) * 43758.5453);
      function hash(n) { return HT[n & 4095]; }

      // colour: OKLCH in, linear light out, so every accent keeps the same lightness
      function lch(L, C, h) {
        for (var i = 0; i < 12; i++, C *= .9) {
          var a = C * Math.cos(h), b = C * Math.sin(h);
          var l = Math.pow(L + .3963 * a + .2158 * b, 3), m = Math.pow(L - .1056 * a - .0639 * b, 3), s = Math.pow(L - .0895 * a - 1.2915 * b, 3);
          var c = [4.0767 * l - 3.3077 * m + .231 * s, -1.2685 * l + 2.6098 * m - .3413 * s, -.0042 * l - .7034 * m + 1.7076 * s];
          if (Math.min(c[0], c[1], c[2]) > -.002 && Math.max(c[0], c[1], c[2]) < 1.02) break;
        }
        return c.map(function (v) { return clamp(v, 0, 1); });
      }
      // OKLab of a colour given as 0-1
      function lab(rgb) {
        var c = rgb.map(function (v) { return Math.pow(v, 2.2); });
        var l = Math.cbrt(.4122 * c[0] + .5363 * c[1] + .0515 * c[2]), m = Math.cbrt(.2119 * c[0] + .6807 * c[1] + .1074 * c[2]), s = Math.cbrt(.0883 * c[0] + .2817 * c[1] + .63 * c[2]);
        var a = 1.978 * l - 2.4286 * m + .4506 * s, b = .0259 * l + .7828 * m - .8087 * s;
        return { C: Math.hypot(a, b), h: Math.atan2(b, a) };
      }
      function palette(rgb, dark) {
        var c = lab(rgb), C = Math.min(.17, c.C), h = c.h, deg = Math.PI / 180, H = (h / deg + 360) % 360;
        // light through water leans to cyan in a cool sea and to gold in a warm one, never so far that it is another accent; depth leans the other way
        var lean = [[0, 3], [25, 6], [60, 12], [85, 0], [125, 10], [150, 26], [198, 0], [245, -26], [270, -24], [300, -10], [330, -5], [361, 3]], i = 1;
        while (lean[i][0] < H) i++;
        var from = lean[i - 1], to = lean[i], sh = from[1] + (to[1] - from[1]) * (H - from[0]) / (to[0] - from[0]), hi = h + sh * deg, warm = ss(-30, 5, H > 300 ? H - 360 : H) * ss(115, 85, H > 300 ? H - 360 : H), lo = h - (sh * .4 + (H > 25 && H < 125 ? ((H - 25) * .5 - sh * .4) * ss(125, 95, H) : 0)) * deg;
        return dark
          ? { cDeep: lch(.16 + .03 * warm, C * (.45 + .1 * warm), lo), cMid: lch(.39 + .07 * warm, C * (.8 + .2 * warm), h), cDark: lch(.2 + .05 * warm, C * (.6 + .15 * warm), lo), cSky: lch(.72, C * 1.05, hi), cSun: lch(.89, C * .34, hi), cGlow: lch(.72, C * 1.1, hi), cMark: lch(.95, C * .2, hi) }
          : { cDeep: lch(.925, C * .3, h), cMid: lch(.84, C * .75, hi), cDark: lch(.62, C * .8, h), cSky: lch(.965, C * .25, hi), cSun: [1.2, 1.2, 1.2], cGlow: lch(.8, C * .8, hi), cMark: lch(.46, C, h) };
      }

      // one tile of real water: slopes in RG, height in B, and in A the caustics its surface throws (light traced through it)
      function water() {
        var N = 256, T = new Float32Array(N), hx = new Float32Array(N * N), gx = new Float32Array(N * N), gy = new Float32Array(N * N), ca = new Float32Array(N * N), i, x, y;
        for (i = 0; i < N; i++) T[i] = Math.sin(i / N * 6.28318);
        for (i = 0; i < 18; i++) {
          var ang = i * 2.39996 + .5, k = 1.6 + 8.5 * Math.pow(i / 17, 1.3), kx = Math.round(Math.cos(ang) * k), ky = Math.round(Math.sin(ang) * k), ph = hash(i + 50) * N | 0;
          k = Math.hypot(kx, ky) || 1; var am = Math.pow(k, -1.75);
          for (y = 0; y < N; y++) for (x = 0; x < N; x++) {
            var a = kx * x + ky * y + ph, j = y * N + x, c = T[(a + 64) & 255] * am;
            hx[j] += T[a & 255] * am; gx[j] += c * kx; gy[j] += c * ky;
          }
        }
        for (y = 0; y < N; y++) for (x = 0; x < N; x++) {
          j = y * N + x; var X = x + gx[j] * 4.6 + 512, Y = y + gy[j] * 4.6 + 512, xi = X | 0, yi = Y | 0, fx = X - xi, fy = Y - yi;
          var r0 = (yi & 255) * N, r1 = (yi + 1 & 255) * N, c0 = xi & 255, c1 = xi + 1 & 255;
          ca[r0 + c0] += (1 - fx) * (1 - fy); ca[r0 + c1] += fx * (1 - fy); ca[r1 + c0] += (1 - fx) * fy; ca[r1 + c1] += fx * fy;
        }
        var o = new Uint8Array(N * N * 4);
        for (i = 0; i < N * N; i++) {
          var l = i % N, up = (i + N) % (N * N), dn = (i - N + N * N) % (N * N), rt = i - l + (l + 1) % N, lf = i - l + (l + 255) % N;
          var lum = (ca[i] * 2 + ca[up] + ca[dn] + ca[rt] + ca[lf]) / 6;
          o[i * 4] = clamp(128 + gx[i] * 52, 0, 255); o[i * 4 + 1] = clamp(128 + gy[i] * 52, 0, 255); o[i * 4 + 2] = clamp(128 + hx[i] * 62, 0, 255);
          o[i * 4 + 3] = 255 * (1 - Math.exp(-Math.max(0, lum - 1) * .42));
        }
        return o;
      }
      // foam: R lace (walls between bubbles), G soft cloud noise
      function foam() {
        var N = 256, o = new Uint8Array(N * N * 4), x, y, i, j;
        function cell(px, py, n, sd) {
          var cx = Math.floor(px), cy = Math.floor(py), a = 9, b = 9;
          for (j = -1; j < 2; j++) for (i = -1; i < 2; i++) {
            var u = (cx + i + n) % n, v = (cy + j + n) % n, k = u + v * n + sd, dx = cx + i + hash(k) - px, dy = cy + j + hash(k + 777) - py, q = Math.sqrt(dx * dx + dy * dy);
            if (q < a) { b = a; a = q; } else if (q < b) b = q;
          }
          return clamp(1 - (b - a) * 2.2, 0, 1);
        }
        function val(px, py, n, sd) {
          var cx = Math.floor(px), cy = Math.floor(py), u = ss(0, 1, px - cx), v = ss(0, 1, py - cy);
          function h(a, b) { return hash((a % n) + (b % n) * n + sd); }
          return (h(cx, cy) * (1 - u) + h(cx + 1, cy) * u) * (1 - v) + (h(cx, cy + 1) * (1 - u) + h(cx + 1, cy + 1) * u) * v;
        }
        for (y = 0; y < N; y++) for (x = 0; x < N; x++) {
          var p = (y * N + x) * 4, u = x / N, v = y / N, c = val(u * 6, v * 6, 6, 1) * .5 + val(u * 13, v * 13, 13, 90) * .3 + val(u * 29, v * 29, 29, 400) * .2;
          var wx = u + (c - .5) * .05, wy = v + (c - .5) * .05; wx -= Math.floor(wx); wy -= Math.floor(wy);
          o[p] = 255 * clamp(cell(wx * 11, wy * 11, 11, 5) * .62 + cell(wx * 27, wy * 27, 27, 300) * .3 + (c - .5) * .5, 0, 1); o[p + 1] = 255 * clamp((c - .5) * 1.7 + .5, 0, 1); o[p + 3] = 255;
        }
        return o;
      }
      // the app's mark: R line, G its glow, B the page panes; with `line`, only its line, in that colour
      function mark(n, simple, line) {
        var c = surface(); c.width = c.height = n; var x = c.getContext('2d'), k = n / 2 / 1.05 / 200;
        function path(dx) {
          x.setTransform(k, 0, 0, k, n / 2 - 186.5 * k + dx, n / 2 - 189.6 * k);
          [[368, 5], [5, 368]].forEach(function (p, i) { x.beginPath(); var X = i ? 5 : 368; x.moveTo(X, 8); x.lineTo(186.5, 99); x.lineTo(186.5, 280); x.lineTo(X, 190); x.closePath(); x.stroke(); });
          x.beginPath(); x.moveTo(186.5, 8); x.lineTo(186.5, 371); x.stroke();
          x.save(); x.beginPath(); x.rect(-60, -60, 500, 500); x.moveTo(368, 8); x.lineTo(186.5, 99); x.lineTo(5, 8); x.lineTo(5, 190); x.lineTo(186.5, 280); x.lineTo(368, 190); x.closePath(); x.clip('evenodd');
          x.beginPath(); x.arc(186.5, 189.6, 181.5, 0, 7);
          if (!simple) {
            x.moveTo(277.3, 189.6); x.ellipse(186.5, 189.6, 90.8, 181.5, 0, 0, 7);
            [[38.4, 86.6, 334.6, 86.6], [5, 189.6, 368, 189.6], [38.7, 294.3, 335.4, 292.6]].forEach(function (l) { x.moveTo(l[0], l[1]); x.lineTo(l[2], l[3]); });
          }
          x.stroke(); x.restore();
        }
        x.lineJoin = x.lineCap = 'round'; x.lineWidth = simple ? 19 : 15;
        if (line) { x.strokeStyle = line; path(0); return c; }
        x.fillStyle = '#000'; x.fillRect(0, 0, n, n); x.globalCompositeOperation = 'lighter';
        x.strokeStyle = '#f00'; path(0);
        x.setTransform(k, 0, 0, k, n / 2 - 186.5 * k, n / 2 - 189.6 * k); x.fillStyle = '#00f'; x.beginPath(); x.moveTo(368, 8); x.lineTo(186.5, 99); x.lineTo(5, 8); x.lineTo(5, 190); x.lineTo(186.5, 280); x.lineTo(368, 190); x.fill();
        x.strokeStyle = '#000'; x.shadowColor = '#0f0'; x.shadowBlur = n * .07; x.shadowOffsetX = 2 * n; x.lineWidth = simple ? 26 : 20; path(-2 * n);
        return c;
      }

      // a damped spring let go at 0: from 0, past 1 and back to it, as a thing does under water. [where, how fast]
      function spring(t, w, z) {
        if (t <= 0) return [0, 0];
        var r = w * Math.sqrt(1 - z * z), e = Math.exp(-z * w * t);
        return [1 - e * (Math.cos(r * t) + z * w / r * Math.sin(r * t)), e * w * w / r * Math.sin(r * t)];
      }
      function half(asp) { return Math.min(.135, asp * .23); }
      // the mark and the words under it as one group in the middle of the screen, in parts of its height from the top
      function place(w, h) {
        var m = half(w / h) * 1.9, words = 90 / h, gap = Math.max(.055, 26 / h), top = .5 - (m + gap + words) / 2;
        return { size: m / .95, mark: top + m / 2, text: top + m + gap, words: words };
      }

      Scene = {
        enter: ENTER, leave: LEAVE, place: place, mark: mark,
        text: {
          color: { dark: '#ffffff', light: '#0b1220' }, out: [0, .22], rest: 2.9,
          // line `i` at `t`: how far under its place, in parts of the screen's height, and how much of it is there
          at: function (t, i) { t -= .29 + i * .01; return { y: .52 * (1 - spring(t, 6, .57)[0]), a: ss(.06, .38, t) }; }
        },
        create: function (canvas, env) {
          var gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: !!env.capture });
          var w = canvas.width, h = canvas.height, asp = w / h, prog = {}, cur, fixed = {};
          var par = gl.getExtension('KHR_parallel_shader_compile');
          // one small program an act; the wave is built early in the hold, where a held frame does not show
          function build(act) {
            if (prog[act]) return prog[act];
            var P = gl.createProgram(); P.u = {}; P.sh = [];
            [[gl.VERTEX_SHADER, 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}'], [gl.FRAGMENT_SHADER, '#define ACT ' + act + '\n' + FRAG]].forEach(function (x) {
              var s = gl.createShader(x[0]); gl.shaderSource(s, x[1]); gl.compileShader(s); gl.attachShader(P, s); P.sh.push(s);
            });
            gl.bindAttribLocation(P, 0, 'a'); gl.linkProgram(P); return prog[act] = P;
          }
          function use(act) {
            var P = build(act); if (cur === P) return; cur = P; gl.useProgram(P);
            if (P.ok) return; P.ok = 1;
            if (!gl.getProgramParameter(P, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(P) + P.sh.map(function (s) { return gl.getShaderInfoLog(s); }));
            for (var n in fixed) u.apply(null, [n].concat(fixed[n]));
            ['W', 'F', 'M'].forEach(function (n, i) { gl.uniform1i(gl.getUniformLocation(P, n), i); });
          }
          function u(n) { var a = [].slice.call(arguments, 1), U = cur.u; if (!(n in U)) U[n] = gl.getUniformLocation(cur, n); gl['uniform' + a.length + 'f'].apply(gl, [U[n]].concat(a)); }
          gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
          gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
          function tex(i, src, size, wrap) {
            gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, gl.createTexture()); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !size);
            if (size) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, src); else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
            [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, wrap], [gl.TEXTURE_WRAP_T, wrap]].forEach(function (p) { gl.texParameteri(gl.TEXTURE_2D, p[0], p[1]); });
          }
          var sz = half(asp), at = place(env.w, env.h);
          tex(0, water(), 256, gl.REPEAT); tex(1, foam(), 256, gl.REPEAT); tex(2, mark(clamp(Math.round(sz * 2 * h * 1.1), 160, 900), env.simple), 0, gl.CLAMP_TO_EDGE);
          var pal = palette(env.accent, env.dark); for (var c in pal) fixed[c] = pal[c];
          fixed.R = [w, h]; fixed.lt = [env.dark ? 0 : 1]; fixed.pxl = [1 / h * Math.max(1, w / env.w)]; fixed.sz = [sz]; fixed.P = [1 - at.mark, 1 - at.text - at.words / 2]; fixed.wd = [clamp(1.9 - .9 * asp, 1, 1.7)]; gl.viewport(0, 0, w, h);
          var dl = Math.hypot(asp + .1, 1), dx = (asp + .1) / dl, dy = 1 / dl, L = .5 * (asp * dx + dy); fixed.D = [dx, dy];
          function linked() { return !par || !!gl.getProgramParameter(prog[3], par.COMPLETION_STATUS_KHR); }
          var scene = {
            // whether the wave can start without a late frame
            ready: function () { return !!(prog[3] && prog[3].hot); },
            draw: function (f) {
              var t = Math.max(0, f.t), d = f.done < 0 ? -1 : f.done;
              // the wave's program: built in the hold, then run once on a single pixel, so its first real frame is not late
              if (t > ENTER + .4 && !(prog[3] || {}).hot) { build(3); if (d < 0 && linked()) { use(3); gl.enable(gl.SCISSOR_TEST); gl.scissor(0, 0, 1, 1); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.disable(gl.SCISSOR_TEST); prog[3].hot = 1; } }
              use(d >= 0 ? 3 : t < ENTER ? 1 : 2);
              function drift(n, a, b, c, e) { u(n, fr(a[0] + a[1] * t), fr(b[0] + b[1] * t), fr(c[0] + c[1] * t), fr(e[0] + e[1] * t)); }
              drift('oA', [.1, .006], [.2, -.015], [.6, -.013], [.3, -.02]);
              drift('oB', [.37, .0035], [.13, .009], [.8, -.005], [.55, .012]);
              drift('oC', [.0, .008], [.5, .012], [.2, .02], [.7, .014]);
              drift('oD', [.4, -.011], [.1, .012], [.3, .02], [.9, -.015]);
              u('oE', (t * .02) % 4096, (-t * .035) % 4096); u('t', t); u('d', d);
              // the mark comes up faster than the water, goes past its place and swings back to it
              var k = spring(t - .24, 6, .58), sway = t > .24 ? Math.exp(-(t - .24) * 2) * Math.sin((t - .24) * 5.2) : 0;
              u('K', -.62 * (1 - k[0]), .2 * sway, clamp(k[1] * .035, -.12, .12), Math.min(1, Math.abs(k[1]) * .16));
              if (d < 0 && t < ENTER) {
                var r = ss(.02, 1, t), a = .055 * ss(.05, .3, t) * (1 - .75 * ss(.55, 1, t));
                u('E', -.07 + 1.35 * (r * .75 + .25 * t / ENTER), a, t * 7.5);
              }
              if (d >= 0) {
                // the front leaves the lower corner slowly, gathering, and crosses at one speed; the last sheet follows
                var x = clamp((d + .1) / 1.34, 0, 1.3), y = clamp((d - .12) / 1.24, 0, 1);
                u('G', -L - .24 + (2 * L + .78) * (.25 * x + .75 * x * x * (1.6 - .6 * Math.min(x, 1))), -L - .72 + (2 * L + 1.07) * (y * y * (3 - 2 * y) * .6 + y * .4), 1.25, .15);
                u('H', 1, .55 + .45 * ss(.15, .7, d), ss(0, .45, d), 1 - ss(LEAVE - .08, LEAVE - .01, d));
              }
              gl.drawArrays(gl.TRIANGLES, 0, 3);
            }
          };
          // call create() when the dialog opens: the first two acts are compiled here, so the press itself waits for nothing
          build(2); if (!(env.at > ENTER)) scene.draw({ t: 0, done: -1 });
          return scene;
        }
      };
    })();

    // --- playing it -----------------------------------------------------------

    /**
     * Draw the scene on `canvas` until it has left, from `from` seconds into
     * the film. The clock starts at the first frame, so a film carried over a
     * reload goes on from the very picture the page before ended on. `how`:
     * 'once' is that one picture and no more; 'wait' builds the scene, which
     * takes up to half a second, and starts at `go`.
     */
    function play(canvas, env, from, tell, how) {
        var scene = null, stopped = false, zero = 0, done = 0, asked = 0, slow = 0, seen = 0, last = 0, scale = 1;
        var frame = self.requestAnimationFrame ? function (fn) { self.requestAnimationFrame(fn); } : function (fn) { setTimeout(fn, 16); };
        function build() {
            var most = Math.sqrt(MOST_PIXELS / (env.w * env.h));
            env.dpr = Math.min(env.ratio, MOST_DPR, most) * scale;
            canvas.width = Math.max(1, Math.round(env.w * env.dpr));
            canvas.height = Math.max(1, Math.round(env.h * env.dpr));
            if (zero) env.at = Infinity;
            scene = Scene.create(canvas, env);
            // A new size empties the canvas: the film is on it again before anyone looks.
            if (zero) paint();
        }
        function paint() {
            var at = Date.now();
            scene.draw({ t: (at - zero) / 1000, done: done ? (at - done) / 1000 : -1 });
        }
        function draw(now) {
            if (stopped) return;
            if (done && Date.now() - done >= Scene.leave * 1000) { stopped = true; tell({ gone: true }); return; }
            // A device that cannot keep up gets fewer pixels, never fewer
            // frames. Not while the page behind is loading: that is one slow
            // second, not a slow device.
            if (last && now - last < 250) {
                seen++;
                if (now - last > 24) slow++;
                if (seen >= 40) {
                    if (slow > 20 && scale > 0.5 && !done) { scale *= 0.75; build(); }
                    seen = slow = 0;
                }
            }
            last = now;
            // The wave is the heaviest part and is made ready while the film
            // plays; it starts when it can run, not half built.
            if (asked && !done && (!scene.ready || scene.ready() || Date.now() - asked > 2000)) { done = Date.now(); tell({ leaving: true }); }
            var opening = !zero;
            if (opening) zero = Date.now() - from * 1000;
            paint();
            if (how === 'once') return;
            if (opening) tell({ drawn: zero });
            frame(draw);
        }
        canvas.addEventListener && canvas.addEventListener('webglcontextlost', function () { stopped = true; tell({ lost: true }); });
        env.at = from;
        build();
        if (how !== 'wait') draw(0);
        return {
            go: function () { draw(0); },
            done: function () { asked = Date.now(); },
            size: function (w, h) { if (!stopped && (w !== env.w || h !== env.h)) { env.w = w; env.h = h; build(); } },
            stop: function () { stopped = true; },
        };
    }

    // --- the worker half ------------------------------------------------------

    // The film is drawn off the page's own thread where the browser allows: the
    // new version starts up on that thread, for up to a second at a time.
    if (typeof document === 'undefined') {
        var playing = null;
        self.onmessage = function (e) {
            var m = e.data;
            try {
                if (m.canvas) playing = play(m.canvas, m.env, m.from, function (news) { self.postMessage(news); }, m.how);
                else if (m.go && playing) playing.go();
                else if (m.done && playing) playing.done();
                else if (m.w && playing) playing.size(m.w, m.h);
            } catch (err) { self.postMessage({ lost: true, why: String(err) }); }
        };
        return;
    }

    // --- the page half --------------------------------------------------------

    var root = document.documentElement;
    var KEEP = ['v', 'version', 'from', 'before', 'started', 'at', 'phase', 'loads', 'title', 'line', 'dir', 'font', 'colors', 'dark', 'calm', 'simple'];
    var box = null, words = null, title = null, line = null, action = null, canvas = null, still = null;
    /** The film on screen, and one built and waiting for a press. */
    var reel = null, spare = null, record = null, watch = null, leaving = null, ended = null, shut = null, sized = null;
    /** Resolves once the film covers what is under it (or cannot play). */
    var opened = Promise.resolve();
    /** The wall-clock time the film's own clock reads zero at. */
    var zero = 0;
    /** How far the picture steps back behind long words ('': not at all). */
    var dim = '';
    var held = null, gone = null;

    function read() {
        try {
            var r = JSON.parse(sessionStorage.getItem(KEY) || 'null');
            return r && r.v === 1 && typeof r.started === 'number' && Date.now() - r.started < STALE_MS && r.started <= Date.now() + 5000 ? r : null;
        } catch (e) { return null; }
    }
    function save() {
        if (!record) return;
        var out = {};
        for (var i = 0; i < KEEP.length; i++) out[KEEP[i]] = record[KEEP[i]];
        try { sessionStorage.setItem(KEY, JSON.stringify(out)); } catch (e) { /* the film ends with this page */ }
    }
    function forget() {
        try { sessionStorage.removeItem(KEY); } catch (e) { /* nothing kept */ }
    }
    /** The page is going: the next one takes the film up from this moment. */
    function leaveOff() {
        if (!record || leaving) return;
        if (zero) record.at = (Date.now() - zero) / 1000;
        save();
    }
    function rgb(name, fallback) {
        // The app keeps its colours as "R G B" (src/index.css).
        var v = '';
        try { v = getComputedStyle(root).getPropertyValue(name).trim(); } catch (e) { /* no styles yet */ }
        var p = v.split(/[\s,]+/).map(Number);
        return p.length >= 3 && p.slice(0, 3).every(isFinite) ? p.slice(0, 3) : fallback;
    }
    function css(c, a) { return 'rgba(' + c.map(Math.round).join(',') + ',' + (a === undefined ? 1 : a) + ')'; }
    function mix(a, b, k) { return a.map(function (x, i) { return x + (b[i] - x) * k; }); }

    /** The still page under the film: all there is without WebGL or with motion
     *  switched off, and what a lost film leaves behind. */
    function backdrop() {
        var c = record.colors.accent, end = record.dark ? [2, 8, 18] : [255, 255, 255];
        return 'linear-gradient(to bottom,' + css(mix(c, end, record.dark ? 0.62 : 0.86)) + ',' + css(mix(c, end, record.dark ? 0.88 : 0.62)) + ')';
    }
    function ink() { return record.dark ? Scene.text.color.dark : Scene.text.color.light; }

    /** Everything else on the page: out of reach, and silent to a screen reader. */
    function others(off) {
        if (!document.body) return;
        for (var el = document.body.firstElementChild; el; el = el.nextElementSibling) {
            if (el === box || el.tagName === 'SCRIPT') continue;
            if (off && !el.inert) { el.inert = true; el.setAttribute('data-moment-inert', ''); }
            else if (!off && el.hasAttribute('data-moment-inert')) { el.inert = false; el.removeAttribute('data-moment-inert'); }
        }
    }
    function keys(e) {
        // The page's own shortcuts and its dialogs' Escape: none of them now.
        e.stopImmediatePropagation();
        if (e.key === 'Tab' && !(action && action.style.display !== 'none')) e.preventDefault();
    }

    function lay() {
        box = document.createElement('div');
        box.setAttribute('data-update-moment', '');
        box.tabIndex = -1;
        box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', record.title);
        if (record.dir) box.dir = record.dir;
        // Style properties, not a style attribute: the page's policy refuses those.
        var s = box.style;
        s.position = 'fixed'; s.top = s.right = s.bottom = s.left = '0';
        // One under the boot guard's own panel, over everything of the app's.
        s.zIndex = '2147483646'; s.overflow = 'hidden'; s.outline = 'none'; s.touchAction = 'none';
        s.color = ink();
        // By name: the next page draws this before its stylesheet is there.
        s.fontFamily = record.font || 'inherit';

        words = document.createElement('div');
        words.setAttribute('role', 'status');
        s = words.style;
        s.position = 'absolute'; s.left = s.right = '0';
        s.boxSizing = 'border-box'; s.padding = '0 max(2rem, env(safe-area-inset-left))'; s.textAlign = 'center'; s.opacity = '0';
        title = document.createElement('p');
        s = title.style; s.margin = '0 auto'; s.maxWidth = '34rem'; s.fontSize = 'clamp(1.5rem, 1.2rem + 1vw, 2.25rem)'; s.lineHeight = '1.3'; s.fontWeight = '600'; s.textWrap = 'balance';
        line = document.createElement('p');
        s = line.style; s.margin = '0.375rem auto 0'; s.maxWidth = '34rem'; s.fontSize = 'clamp(1.0625rem, 0.95rem + 0.5vw, 1.375rem)'; s.lineHeight = '1.5'; s.fontWeight = '500'; s.textWrap = 'balance';
        action = document.createElement('button');
        action.type = 'button';
        s = action.style; s.display = 'none'; s.margin = '1rem auto 0'; s.minHeight = '2.75rem'; s.padding = '0.5rem 1.25rem'; s.font = 'inherit'; s.fontWeight = '500';
        s.color = 'inherit'; s.background = record.dark ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.6)'; s.border = '1px solid currentColor'; s.borderRadius = '0.5rem'; s.cursor = 'pointer';
        words.appendChild(title); words.appendChild(line); words.appendChild(action);
        box.appendChild(words);
        // Beside the body, not in it: on the new page this runs before there
        // is one, and the app never sees a stranger among its own.
        root.appendChild(box);
        title.textContent = record.title; line.textContent = record.line;
        settle();
        self.addEventListener('keydown', keys, true);
        self.addEventListener('resize', resized);
        self.addEventListener('pagehide', leaveOff);
        others(true);
        // A part of the app that mounts under the film (a toast, the new
        // version's own root) is as far out of reach as the rest.
        if (typeof MutationObserver === 'function') {
            watch = new MutationObserver(function () { others(true); });
            if (document.body) watch.observe(document.body, { childList: true });
            else document.addEventListener('DOMContentLoaded', function () { if (watch) { watch.observe(document.body, { childList: true }); others(true); } });
        }
    }
    function resized() {
        // Once a drag has ended: each new size is the whole scene built again.
        // Not under the wave, which would stop for it; the canvas stretches.
        clearTimeout(sized);
        sized = setTimeout(function () { if (leaving || !box) return; settle(); if (reel) reel.send({ w: self.innerWidth, h: self.innerHeight }); }, 200);
    }
    /** How the page looks now: what the film is coloured from. */
    function look(simple) {
        return { simple: !!simple, dark: root.classList.contains('dark'), calm: root.getAttribute('data-motion') === 'reduce', colors: { accent: rgb('--accent-rgb', [3, 105, 161]), canvas: rgb('--c-slate-900', [23, 23, 23]) } };
    }
    function env(of) {
        var c = of.colors, unit = function (v) { return v.map(function (x) { return x / 255; }); };
        return { w: self.innerWidth, h: self.innerHeight, dpr: 1, ratio: self.devicePixelRatio || 1, dark: of.dark, capture: false, accent: unit(c.accent), canvasColor: unit(c.canvas), simple: !!of.simple };
    }

    /** What a film is built for. */
    function key(e) { return [e.w, e.h, e.ratio, e.dark, e.accent, e.canvasColor, e.simple].join(); }

    /** A canvas to cover the whole box. */
    function sheet() {
        var c = document.createElement('canvas'), s = c.style;
        c.setAttribute('aria-hidden', 'true');
        s.position = 'absolute'; s.top = s.left = '0'; s.width = s.height = '100%'; s.display = 'block';
        return c;
    }
    /** The film in its worker (or here, where there is none), on its own canvas. */
    function put(e, from, how) {
        var c = sheet(), m = { canvas: c, heard: null, same: key(e) };
        var tell = function (news) { if (news.lost) m.lost = true; if (m.heard) m.heard(news); else m.early = news; };
        if (threaded()) {
            var w = m.worker = new Worker(SELF), off = c.transferControlToOffscreen();
            w.onmessage = function (ev) { tell(ev.data); };
            w.onerror = function () { tell({ lost: true }); };
            w.postMessage({ canvas: off, env: e, from: from, how: how }, [off]);
            m.send = function (what) { w.postMessage(what); };
        } else {
            m.play = play(c, e, from, tell, how);
            m.send = function (what) { if (what.go) m.play.go(); else if (what.done) m.play.done(); else m.play.size(what.w, what.h); };
        }
        m.end = function () { if (m.worker) m.worker.terminate(); else m.play.stop(); };
        return m;
    }
    /** Start the film from `from` seconds in; `first` once a frame is up, or it cannot play. */
    function film(from, first) {
        function lost() {
            if (canvas) canvas.style.display = 'none';
            if (reel) reel.end();
            canvas = null; reel = null;
            if (box && !leaving) { box.style.background = backdrop(); emblem(); }
            first();
            if (gone) gone();
        }
        function heard(news) {
            if (news.drawn) { zero = news.drawn; first(); }
            else if (news.leaving) fade(words, '0', 220);
            else if (news.gone) { if (gone) gone(); }
            else if (news.lost) { if (news.why) console.warn('[update] the film stopped:', news.why); lost(); }
        }
        try {
            var e = env(record), kept = spare;
            spare = null;
            // Built when the dialog opened; not if the window or the colours changed since.
            if (kept && (kept.lost || from || kept.same !== key(e))) { kept.end(); kept = null; }
            reel = kept || put(e, from);
            reel.heard = heard;
            canvas = reel.canvas;
            box.insertBefore(canvas, words);
            if (record.told) settle();
            // Drawn in this page, it has already said so.
            if (reel.early) heard(reel.early);
            if (kept) kept.send({ go: true });
        } catch (err) { lost(); }
    }
    /** Whether this browser draws WebGL off the page's thread. */
    function threaded() {
        try { return typeof Worker === 'function' && !!HTMLCanvasElement.prototype.transferControlToOffscreen && !!new OffscreenCanvas(1, 1).getContext('webgl'); } catch (e) { return false; }
    }
    /** The app's mark, drawn once and still: where the film cannot play, or
     *  must not. */
    function emblem() {
        still = Scene.mark(720, record.simple, record.dark ? '#ffffff' : css(record.colors.accent));
        still.setAttribute('aria-hidden', 'true');
        settle();
        box.insertBefore(still, words);
    }
    /** The words, and the still mark if it is up, where this window has them.
     *  What is said after the first lines can be long, in large text or a low
     *  window: then it moves up until its button is in view, over a mark that
     *  steps back, and scrolls if the window is lower than the words. */
    function settle() {
        var w = self.innerWidth, h = self.innerHeight, at = Scene.place(w, h), edge = 16, top = at.text * h, l = words.style, read = words.scrollTop;
        l.maxHeight = 'none'; l.overflowY = 'visible';
        var tall = words.offsetHeight, over = !!record.told && top + tall + edge > h;
        if (over) {
            top = Math.max(edge, h - edge - tall);
            if (tall > h - 2 * edge) { l.maxHeight = h - 2 * edge + 'px'; l.overflowY = 'auto'; l.touchAction = 'pan-y'; }
        }
        words.scrollTop = read;
        l.top = top / h * 100 + '%';
        var back = over && top < (at.mark + at.size * .475) * h;
        if (back) box.style.background = backdrop();
        dim = back ? '0.2' : '';
        [canvas, still].forEach(function (el) { if (el) el.style.opacity = dim; });
        if (!still) return;
        var n = at.size * h, s = still.style;
        s.position = 'absolute'; s.left = '50%'; s.top = at.mark * 100 + '%'; s.width = s.height = n + 'px'; s.margin = -n / 2 + 'px 0 0 ' + -n / 2 + 'px';
    }
    /** The two lines come up on the same spring as the mark, from `from`
     *  seconds into the film: a page that takes over half way goes on there. */
    function roll(from) {
        var rest = Scene.text.rest;
        if (from >= rest || !title.animate) return;
        [title, line].forEach(function (el, i) {
            var frames = [], n = Math.round(rest * 60);
            for (var f = 0; f <= n; f++) {
                var at = Scene.text.at(rest * f / n, i);
                frames.push({ transform: f === n ? 'none' : 'translateY(' + (at.y * 100).toFixed(3) + 'vh)', opacity: f === n ? 1 : +at.a.toFixed(3) });
            }
            el.animate(frames, { duration: rest * 1000, delay: -from * 1000, fill: 'backwards' });
        });
    }
    function fade(el, to, ms, wait) {
        el.style.transition = 'opacity ' + ms + 'ms ease ' + (wait || 0) + 'ms';
        void el.offsetWidth;
        el.style.opacity = to;
    }

    function show() {
        lay();
        if (record.calm) {
            box.style.background = backdrop();
            emblem();
            box.style.opacity = '0'; fade(box, '1', 200);
            fade(words, '1', 200);
        } else {
            // The words ride on the film's own clock, from its first picture.
            var up = function () {
                if (!box || leaving || words.style.opacity === '1') return;
                words.style.opacity = '1';
                roll(zero ? (Date.now() - zero) / 1000 : 0);
            };
            film(0, up);
            setTimeout(up, 1500);
        }
        try { box.focus({ preventScroll: true }); } catch (e) { /* focus is a nicety */ }
    }

    var api = {
        /** True from the press until the updated app is in view. */
        active: false,
        /** What the film was started with (`started`, `phase`, `from`...). */
        record: null,

        /** A press may follow: have the film built. `false`: it will not.
         *  `simple`: with the mark's Simple cut, as the app's own logo. */
        ready: function (on, simple) {
            if (on === false) { if (spare) spare.end(); spare = null; return; }
            if (api.active || spare || root.getAttribute('data-motion') === 'reduce') return;
            try { spare = put(env(look(simple)), 0, 'wait'); } catch (e) { spare = null; }
        },

        /**
         * The restart has been agreed: cover the page. `o`: version, from,
         * before, title, line, simple (the mark's Simple cut).
         */
        start: function (o) {
            if (api.active) return;
            var now = look(o.simple);
            record = {
                v: 1, version: o.version, from: o.from, before: o.before, started: Date.now(), at: 0, phase: 'installing', loads: 0,
                title: o.title, line: o.line, dir: getComputedStyle(root).direction === 'rtl' ? 'rtl' : '', font: getComputedStyle(root).fontFamily,
                dark: now.dark, calm: now.calm, colors: now.colors,
                simple: now.simple,
            };
            api.active = true; api.record = record;
            held = document.activeElement;
            save();
            // A film that cannot be shown never stops the update under it.
            try { show(); } catch (e) { api.drop(); }
        },

        /** The second line, and (`press`) a button under it. */
        say: function (text, label, press) {
            if (!api.active || !line) return;
            // Asked for again on every wait: laid out anew only when it changed, or a scroll would jump back.
            var fresh = line.textContent !== text || action.textContent !== (label || '');
            if (line.textContent !== text) line.textContent = text;
            record.line = text; record.told = true; save();
            action.style.display = label ? 'block' : 'none';
            // Only a new word: writing the same one makes a screen reader say it all again.
            if (action.textContent !== (label || '')) action.textContent = label || '';
            action.onclick = label ? press : null;
            if (fresh) settle();
        },

        /** It worked: both lines change under one short fade. */
        finish: function (head, text) {
            if (!api.active || !title || leaving) return;
            fade(words, '0', 140);
            setTimeout(function () {
                if (!title || leaving) return;
                title.textContent = head; line.textContent = text;
                settle();
                box.setAttribute('aria-label', head);
                fade(words, '1', 220);
            }, 150);
        },

        /** About to load the new version: the film plays on until this page
         *  is gone, and the next one takes it up there. */
        carry: function () {
            if (!api.active) return;
            record.phase = 'reloading'; record.loads = (record.loads || 0) + 1;
            leaveOff();
        },

        /**
         * The app behind is ready: the wave takes the film away. `quiet` (an
         * update that did not take) fades instead. Resolves when it is gone.
         */
        leave: function (quiet) {
            if (!api.active) return Promise.resolve();
            if (leaving) return leaving;
            leaving = new Promise(function (resolve) { ended = resolve; });
            forget();
            var go = function () {
                clearTimeout(shut);
                if (!box) return;
                action.style.display = 'none';
                box.style.pointerEvents = 'none';
                if (quiet || record.calm || !reel) {
                    fade(box, '0', 350);
                    setTimeout(clear, 400);
                    return;
                }
                box.style.background = 'none';
                if (canvas) canvas.style.opacity = '';
                gone = clear;
                reel.send({ done: true });
                // A film that stalls half way never keeps the app covered.
                setTimeout(clear, Scene.leave * 1000 + 3200);
            };
            // Nobody is looking: keep the wave for when they are.
            var seen = function () {
                if (document.visibilityState === 'hidden') return;
                document.removeEventListener('visibilitychange', seen);
                opened.then(go);
            };
            document.addEventListener('visibilitychange', seen);
            seen();
            return leaving;
        },

        /** Gone at once: the boot guard has something to say. */
        drop: function () { if (api.active) { forget(); clear(); } },
    };
    self.terramentorMoment = api;

    function clear() {
        if (!api.active) return;
        clearTimeout(shut);
        if (watch) watch.disconnect();
        self.removeEventListener('keydown', keys, true);
        self.removeEventListener('resize', resized);
        self.removeEventListener('pagehide', leaveOff);
        others(false);
        if (reel) reel.end();
        if (box && box.parentNode) box.parentNode.removeChild(box);
        // An update that did not take goes back to the button it was asked from.
        try { if (held && held.isConnected && held !== document.body) held.focus({ preventScroll: true }); } catch (e) { /* focus is a nicety */ }
        box = words = title = line = action = canvas = still = reel = watch = gone = held = null;
        api.active = false; api.record = record = null; leaving = null; zero = 0; dim = '';
        if (ended) ended();
        ended = null;
    }

    // --- the new page ---------------------------------------------------------

    record = read();
    if (record && (record.loads || 0) <= MOST_LOADS) {
        api.active = true; api.record = record;
        try { resume(); } catch (e) { api.drop(); }
    } else { record = null; forget(); }

    function resume() {
        lay();
        words.style.opacity = '1';
        if (!record.calm) roll(record.at || (Date.now() - record.started) / 1000);
        box.style.background = backdrop();
        if (record.calm) emblem(); else opened = new Promise(function (resolve) {
            // The worker takes a moment to start, and the browser keeps the
            // page before on view only until this one paints. So the moment
            // that page ended on is drawn here first, under the film.
            var first = null;
            if (record.at && threaded()) {
                try {
                    first = sheet(); first.style.opacity = dim; box.insertBefore(first, words);
                    play(first, env(record), record.at, function () { }, 'once');
                } catch (e) { /* the plain colours, for a moment */ }
            }
            film(record.at || 0, function () {
                // The film's first picture is this one: nothing changes here.
                setTimeout(function () { if (first && first.parentNode) first.parentNode.removeChild(first); resolve(); }, 200);
            });
            setTimeout(resolve, 3000);
        });
        // Whatever happens to the app behind it, the film does not stay.
        // Counted while someone is looking: in another tab it covers nothing.
        if (record.phase === 'reloading') (function cap() {
            shut = setTimeout(function () {
                if (document.visibilityState === 'hidden') cap(); else api.leave(true);
            }, NEW_PAGE_CAP_MS);
        })();
    }
})();
