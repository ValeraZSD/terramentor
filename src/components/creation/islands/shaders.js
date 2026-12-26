// The islands' programs. Every one is written for WebGL 1, with highp fragments: a device without them gets the list.

// ---- shaders
const LOD = `#ifdef GL_EXT_shader_texture_lod\n#extension GL_EXT_shader_texture_lod:enable\n#define at(s,p) texture2DLodEXT(s,p,0.)\n#else\n#define at(s,p) texture2D(s,p)\n#endif\n`;
const VS = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';
const HEAD =
    LOD +
    `precision highp float;
uniform vec2 R;uniform float px;
float ss(float a,float b,float x){x=clamp((x-a)/(b-a),0.,1.);return x*x*(3.-2.*x);}
vec3 tone(vec3 c){c=mix(c,1.-.25*exp((.75-c)*4.),step(.75,c));return pow(max(c,0.),vec3(.4545));}
vec3 lin(vec3 c){return pow(c,vec3(2.2));}
float dith(){return fract(52.98*fract(dot(gl_FragCoord.xy,vec2(.06711,.00584))))-.5;}
`;
// where the words stand: calm water, soft at its edge; Qc = middle and half size, Qr = how soft
const QUIET = `uniform vec4 Qc;uniform float Qr,Qb;
float calmAt(vec2 s,float n){vec2 v=s-Qc.xy;return ss(Qr,0.,max(-v.y-Qc.w+Qb*v.x*v.x,0.)+n);}
uniform vec4 Qw; // by day: the middle of the words and how far their light reaches
float nearAt(vec2 s){float H=R.y*px;return ss(Qw.y-.62*H,Qw.y+.10*H,s.y);} // the same sea comes nearer and lies calmer, over more than half the picture
float wordAt(vec2 s){vec2 v=(s-Qw.xy)/Qw.zw;return exp(-dot(v,v));}
`;
// where a pixel looks: Cm = principal point and focal length, E = eye, Cs = cos and sin of the pitch
const CAM = `uniform vec3 Cm,E;uniform vec2 Cs;
vec3 ray(vec2 s){vec2 u=(s-Cm.xy)/Cm.z;return vec3(u.x,-Cs.y-u.y*Cs.x,-Cs.x+u.y*Cs.y);}
`;
const MAPF = `uniform sampler2D H;uniform vec4 Mp;uniform float YS;
float dec(vec2 c){float h=(c.x*65280.+c.y*255.)/65535.*3.2-1.2;return h>0.?h*(.090+.90*h):h;} // beaches lie flatter than the bed; bent here, not in the map, so the coast is not cut along its grid
float hh(vec2 q){return dec(at(H,(q-Mp.xy)*Mp.zw).rg);}
`;
// slopes, sun shadow and open sky of the height map
const BAKE =
    HEAD +
    MAPF +
    `uniform vec3 S;uniform vec2 tx;
void main(){vec2 uv=gl_FragCoord.xy/R,q=uv/Mp.zw+Mp.xy;vec2 e=tx*1.25;
 float h=hh(q),gx=hh(q+vec2(e.x,0.))-hh(q-vec2(e.x,0.)),gz=hh(q+vec2(0.,e.y))-hh(q-vec2(0.,e.y));
 vec2 g=vec2(gx,gz)/(2.*e)*YS;
 float y=max(h,0.)*YS+.004,sh=1.,k=length(S.xz),st=.012;vec2 d=S.xz/k;float up=S.y/k,x=.010;
 for(int i=0;i<34;i++){vec4 m=at(H,(q+d*x-Mp.xy)*Mp.zw);float t=max(dec(m.rg),0.)*YS+m.a*.4;sh=min(sh,.5+(y+up*x-t)/(x*.13+.010)*.5);x+=st;st*=1.05;}
 float ao=0.;for(int i=0;i<8;i++){float a=float(i)*.7854+.3;vec2 o=vec2(cos(a),sin(a));vec4 m=at(H,(q+o*.08-Mp.xy)*Mp.zw);ao+=max(0.,(max(dec(m.rg),0.)*YS+m.a*.26-y)/.08);}
 gl_FragColor=vec4(clamp(g*.5+.5,0.,1.),clamp(sh,0.,1.),exp(-ao*.17));}`;

// the still picture: the bed seen through deep or shallow water, the ground, its light. Alpha: 0 = land, else how far from the shore
const BASE =
    HEAD +
    CAM +
    MAPF +
    QUIET +
    `uniform sampler2D B,L,N;uniform vec3 S;uniform float dk,rest,Qy;uniform vec2 sd;
uniform vec3 c0,c1,c2,c3,cQ,sand,leaf,leaf2,rock,sun,sky,haze,glit,lamp;
vec4 nz(vec2 p){return texture2D(N,p+sd);}
uniform float acw;
vec3 ramp(float d){vec3 c=mix(c0,c1,ss(0.,mix(.24,.17,acw),d));c=mix(c,c2,ss(.16,.55,d));return mix(c,c3,ss(.42,1.,d));}
void main(){
 vec2 s=vec2(gl_FragCoord.x,R.y-gl_FragCoord.y)*px;vec3 rd=normalize(ray(s));float tw=-E.y/rd.y;vec3 P=E+rd*tw;
 float quiet=calmAt(s,0.);
 vec2 uv=(P.xz-Mp.xy)*Mp.zw;vec4 lm=at(L,uv);vec4 n0=nz(P.xz*.11+.3);
 vec3 G=P;float hit=0.,h=0.;
 if(lm.b>.004){float top=1.5*YS,t0=(top-E.y)/rd.y,dt=(tw+.02-t0)/13.,x=t0,a=t0;
  for(int i=0;i<13;i++){x+=dt;vec3 p=E+rd*x;float y=hh(p.xz)*YS;if(p.y<y&&y>0.){hit=1.;break;}a=x;}
  if(hit>0.){float b=x;for(int i=0;i<6;i++){float m=(a+b)*.5;vec3 p=E+rd*m;if(p.y<hh(p.xz)*YS)b=m;else a=m;}G=E+rd*b;}
 }
 vec2 gq=G.xz;vec4 bk=at(B,(gq-Mp.xy)*Mp.zw),m0=at(H,(gq-Mp.xy)*Mp.zw);
 vec4 nf=nz(gq*1.7),nn=nz(gq*4.3);
 float rough=(nz(gq*.47+.21).r-.5)*.085+(nz(gq*1.05).r-.5)*.03;
 h=dec(m0.rg);h+=rough*ss(-.5,.05,h);
 // ---- water
 vec4 bq=at(B,uv),b1=nz(P.xz*.42+.13),b2=nz(P.xz*1.9);
 float d0=-hh(P.xz),d=d0-rough*ss(1.,.3,d0);
 // sandbanks: long bars that lie across the swell, with darker channels between them
 float bar=1.-abs(nz(vec2(P.x*.30+P.z*.16,P.z*1.05-P.x*.24)+.7).r*2.-1.),fb=1.-abs(nz(vec2(P.x*.75+P.z*.3,P.z*2.3-P.x*.5)+.2).r*2.-1.);
 float bank=ss(.98,.50,d)*ss(.02,.22,d);
 d-=(b1.r-.5)*.20*ss(1.15,.35,d)*ss(.05,.3,d);d=mix(d,1.05,quiet);
 d+=bank*(.05-.15*bar*bar-.06*fb*fb);d=max(d,0.);
 vec3 col=ramp(d);
 // what lies under the shallows is ground, not coloured water: rock and sand, seen through as much water as stands over it
 {vec4 b3=nz(P.xz*.95+.6);float lum=ss(.30,.62,b3.r*.6+b2.r*.4);vec3 bd=mix(mix(rock,leaf,.35)*.38,sand,lum)*(.72+.56*b2.g);col=mix(col,bd*exp(-d*vec3(5.2,2.0,1.5))*mix(.95,.40,dk)+col*.30,ss(.62,.24,d)*mix(.62,.74,dk)*(1.-quiet));}
 // over a flat bank the last hand of water is clear and shows wet sand, greener as it deepens; only a steep shore is pale all along
 float gr=length(bq.rg-.5)*2./YS;{float fl=ss(1.5,.7,gr)*ss(.34,.02,d)*(1.-quiet);vec3 ws=sand*mix(vec3(.34,.62,.60),vec3(.70,.74,.64),exp(-d*11.))*(.86+.30*(b2.g-.5)+.30*(b1.r-.5));col=mix(col,ws*mix(.92,.34,dk),fl*.86);}
 float weed=ss(.56,.74,b1.b*.7+b2.r*.3)*ss(.12,.3,d)*ss(.85,.45,d);col*=1.-weed*.30;
 col*=1.+(b2.g-.5)*.24*ss(.55,.0,d);
 col*=mix(mix(.70,.50,dk),1.,mix(1.,bq.b,ss(1.,.2,d)));
 // slow deep and light places, so that the open sea is no flat colour
 float swell=nz(vec2(P.x*.10+P.z*.03,P.z*.20)+.15).b*.65+nz(P.xz*.23+.4).r*.35;col*=1.+(swell-.5)*mix(.40,.70,dk)*(1.-ss(.0,.5,quiet));
 col=mix(col,sky*mix(.62,.50,dk),mix(.10,.05,dk)*(1.-.5*quiet));
 if(dk>.5)col+=lamp*lm.r*lm.r*.20;
 if(dk>.5)col=mix(col,cQ,quiet*.92);else{float ne=nearAt(s),wo=wordAt(s);col=mix(col,mix(c2,c1,.42),ne*.72*ss(.20,.60,d));col=mix(col,mix(c1,cQ,.30),wo*.80*max(quiet,ss(.20,.60,d)));} // by day it is one sea, a little clearer towards us; behind the words it lies lightest
 float sh=clamp(d/max(gr,.38)/.9,0.,1.);
 float al=.2+.8*sqrt(mix(sh,1.,quiet));
 // ---- land
 float ld=hit*ss(0.,.016,h)*ss(0.,.016,dec(m0.rg));
 if(ld>0.){
  float age=clamp(m0.b,0.,1.);
  vec2 gs=(bk.rg-.5)*2.+vec2(nz(gq*1.7+vec2(.012,0.)).r-nf.r,nz(gq*1.7+vec2(0.,.012)).r-nf.r)*mix(2.8,1.1,ss(.1,.6,age))*ss(.05,.3,h)+vec2(nz(gq*4.3+vec2(.014,0.)).r-nn.r,nz(gq*4.3+vec2(0.,.014)).r-nn.r)*mix(1.0,.0,ss(.1,.6,age))*ss(.05,.2,h);
  vec3 n=normalize(vec3(-gs.x,1.,-gs.y));
  float wash=.050+.03*n0.r,wet=ss(wash+.03,wash-.02,h);
  float green=age+(nf.g-.5)*.5+(nf.r-.5)*.35,veg=ss(.03,.13,h+(nf.r-.5)*.13+(nn.r-.5)*.05)*ss(.34,.80,green);
  vec4 ns=nz(vec2(gq.x*1.3+gq.y*.6,h*2.1+gq.y*.35)); // layers of rock: the noise lies along the height there, so a steep face shows ledges and no streaks
  float steep=ss(.62,1.10,length(gs)*mix(1.,.72,ss(.4,1.,age))+(ns.r-.5)*.6)*ss(.08,.2,h);
  float strand=ss(.13,.045,h+(nf.b-.5)*.09);
  vec3 stone=rock*(.74+.22*nn.r+.50*(nf.r-.5)+.36*(nz(gq*.8).b-.5));stone=mix(stone,sand*(.62+.30*nn.r+.45*(nf.r-.5)),mix(.86,.18,ss(.05,.50,age))+.14*ss(.5,.8,nf.b));
  stone*=mix(.80,.66,dk)*mix(vec3(1.),vec3(1.60,1.30,1.),(1.-ss(.05,.45,age))*dk);vec3 al2=mix(stone,sand*(.92+.18*(nn.g-.5)+.12*(nf.b-.5)),strand);
  al2*=mix(vec3(1.),vec3(.58,.62,.64),wet);
  vec3 gn=mix(leaf,leaf2,ss(.3,.75,nf.b*.55+nz(gq*.9+.4).r*.45));gn=mix(gn,sand*.62,ss(.62,.8,nz(gq*1.3+.7).b)*.45);
  float tuft=nz(gq*3.1+.2).g;gn*=.72+.56*tuft;
  al2=mix(al2,gn,veg*(1.-steep*.75));al2=mix(al2,mix(rock,sand,.25)*mix(.80,.50,dk)*(.62+.75*ns.r),steep*.66);
  float nl=max(dot(n,S),0.),sg=bk.b*bk.b*(3.-2.*bk.b);
  vec3 li=sun*nl*mix(1.75,1.55,dk)*sg+sky*(.50+.45*n.y)*bk.a*mix(1.,1.45,dk)+sand*sun*.06*bk.a;
  vec3 lc=al2*li;
  float gls=pow(max(dot(reflect(rd,n),S),0.),18.)*wet*sg;lc+=glit*gls*.30;
  if(dk>.5)lc+=al2*lamp*(lm.r*lm.r*.95+lm.r*.03)*(.35+.65*ss(.9,.2,length(gs)));
  else lc+=(al2*.8+.05)*lamp*lm.r*lm.r*.62;
  col=mix(col,lc,ld);al*=1.-ld;
 }
 if(rest>0.){float g=dot(col,vec3(.25,.6,.15));col=mix(col,mix(vec3(g)*vec3(.72,.95,1.15),col,mix(.60,.52,dk)),rest*(1.-ld)*(1.-quiet)*ss(.9,.3,d0));col*=1.-rest*mix(mix(.16,.46,dk)*ss(1.,.35,d0)+mix(.10,.18,dk),mix(.10,.16,dk),ld)*(1.-quiet);} // stopped: the unwritten places go out, what is written keeps its lamps
 gl_FragColor=vec4(clamp(tone(col)+dith()*.006,0.,1.),al);}`;

// the water over it
const WATER =
    HEAD +
    CAM +
    QUIET +
    `uniform sampler2D K,L,W,N;uniform vec4 Mp;uniform float dk,t,comp,calm,Qy;uniform vec4 oA,oB,oC,Fd;
uniform vec3 c0,c1,c2,c3,sky,haze,foam,glit,lamp;uniform vec4 wk[12];uniform vec4 Bt,Bv,Wb,Cu;uniform vec2 Cs2;uniform float Fw,Ca;
void main(){
 vec2 fc=vec2(gl_FragCoord.x,R.y-gl_FragCoord.y),s=fc*px,ku=vec2(fc.x,R.y-fc.y)/R;vec4 k=at(K,ku);
 if(k.a<.10){gl_FragColor=vec4(k.rgb,1.);return;}
 vec3 r0=ray(s);float tw=-E.y/r0.y;vec3 P=E+r0*tw;vec3 rd=normalize(r0);
 float quiet=calmAt(s,0.),sd=clamp((k.a-.2)/.8,0.,1.);sd*=sd*.9;
 vec2 sw=vec2(P.x*.985+P.z*.17,P.z*.985-P.x*.17);
 vec4 w1=texture2D(W,vec2(sw.x*.12,sw.y*.34)+oA.xy),w2=texture2D(W,P.xz*.60+oA.zw),w3=texture2D(W,vec2(P.x*.94-P.z*.34,P.z*.94+P.x*.34)*1.45+oB.xy);
 if(dk<.5)quiet=.50*nearAt(s)+.32*wordAt(s);
 float amp=(1.-.90*quiet)*calm;vec2 g=((w1.rg-.5)*.24+(w2.rg-.5)*.32+(w3.rg-.5)*.40)*amp;
 float wake=0.;
 // the boat: the water it lies in, the path of its lantern, its wake
 vec2 bv=P.xz-Bt.xy;float br=length(bv);vec3 add=vec3(0.);
 if(br<3.2){float hull=length(vec2(dot(bv,Bv.xy)*.62,dot(bv,vec2(-Bv.y,Bv.x))*1.5));

  float f=fract(t*.19),x=br-.10-f*.62;g+=bv/max(br,.01)*exp(-x*x*420.)*cos(x*60.)*(1.-f)*sin(f*3.14)*.13*Bv.w*(1.-Bv.z);
  k.rgb*=1.-.50*exp(-hull*hull*70.);
  vec2 b2=bv+g*.20;float lp=exp(-dot(b2*vec2(1.,1.3),b2)*22.),st=exp(-b2.x*b2.x*260.)*ss(-.02,.08,b2.y)*exp(-b2.y*5.2);
  add=lamp*Bt.w*(lp*mix(.06,.10,dk)+exp(-dot(b2,b2)*90.)*mix(.08,.26,dk)+st*(.03+1.7*ss(-.02,.16,g.y+g.x*.3))*mix(.30,.62,dk)*(1.-.65*Bv.z));}
 // its wake: the places it has just been, a soft trail that widens behind the stern and dies away. Its foam lies on the water, so it stays where the boat has left it
 if(Wb.w>.01&&distance(P.xz,Wb.xy)<Wb.z){float nr=9.,am=0.;for(int i=0;i<11;i++){vec4 a=wk[i],b=wk[i+1];vec2 d=b.xy-a.xy,v=P.xz-a.xy;float l=dot(d,d);if(l<1e-6)continue;float h=clamp(dot(v,d)/l,0.,1.),r=length(v-d*h),wh=mix(a.z,b.z,h);if(r/wh<nr){nr=r/wh;am=mix(a.w,b.w,h);}}
  float nw=texture2D(N,P.xz*1.1).r,nx=texture2D(N,P.xz*2.6+.4).r,q=nr+(nw+nx-1.)*.42,mid=exp(-q*q*1.5)*am,rim=exp(-(q-1.1)*(q-1.1)*7.)*am; // the two swells it pushes aside are the brighter edges of the trail
  wake=clamp((mid*.19+rim*.19)*(.40+1.1*ss(.25,.8,nx*.6+nw*.4))+exp(-q*q*2.6)*am*am*am*.34,0.,1.);g*=1.-.62*mid;}
 // the shallows shift a little under the moving surface
 vec2 off=g*vec2(26.,17.)*ss(.0,.22,sd)*ss(.985,.86,k.a)*Cm.z*.00067/(R*px)*vec2(1.,-1.);vec4 k2=at(K,ku+off);vec3 col=lin(mix(k.rgb,k2.rgb,ss(k.a*.50,k.a*.64,k2.a)));
 float sl=dot(g,vec2(-.22,-.95));vec3 nr=normalize(vec3(-g.x*.6,1.,-g.y*.6));float fz=pow(1.-max(dot(nr,-rd),0.),4.);
 vec3 sk=mix(sky*mix(1.10,.9,dk),haze,ss(Qy*.85,-40.,s.y)*.8);
 col=mix(col,sk,clamp(fz*mix(1.25,1.5,dk),0.,.7)*(1.-.5*quiet));
 col*=1.+sl*mix(.70,1.25,dk);
 if(sd<.62){float c9=texture2D(W,P.xz*.66+oB.zw+g*.05).a,c8=texture2D(W,P.xz*.95-oA.zw+.37).a,ca=min(c9*1.25,c8*1.25)+.25*c9*c8;col+=mix(glit,c0,.4)*ca*exp(-sd*5.)*mix(.28,.13,dk)*(1.-quiet);}
 // where the sky's light lies on the sea: many small facets, few of them bright
 vec2 fq=s-Fd.xy;float wo=(fq.x*Fd.w-fq.y*Fd.z-(w1.b-.5)*90.)/Fw,way=exp(-wo*wo)*ss(Qy*.98,Qy*.55,s.y)*(1.-.55*ss(.2,1.,dot(fq,Fd.zw)/(R.x*px)));
 if(way>.01){float v1=texture2D(W,vec2(P.x*1.7+P.z*.2,P.z*3.6)+oA.zw*1.3).g,v2=texture2D(W,vec2(P.x*3.7-P.z*.5,P.z*7.4)-oB.xy*1.4).g,da=v1*.52+v2*.42+(w1.b-.5)*.34+(w2.b-.5)*.22;
  col+=mix(glit,haze,.25)*way*(mix(.015,.016,dk)+mix(.07,.05,dk)*ss(.40,.70,da)+mix(.55,.40,dk)*ss(.60,.86,da));}
 // lamps on the water: a broken path towards us
 vec2 uv=(P.xz-Mp.xy)*Mp.zw;vec4 lm=at(L,uv+vec2(g.x*.045,g.y*.012-.004));
 if(lm.g>.03){float pa=lm.g*lm.g,v=texture2D(W,vec2(P.x*1.9+P.z*.2,P.z*7.2)-oB.xy*1.3).g*.6+texture2D(W,vec2(P.x*4.1,P.z*13.)+oA.zw*1.5).g*.4+(w2.g-.5)*.3;col+=lamp*pa*(.03+1.1*ss(.52,.74,v))*mix(.10,.80,dk)*(1.+.4*comp)*(1.-quiet);}
 col+=add;col=mix(col,foam*mix(.98,.62,dk)+lamp*Bt.w*.10*exp(-br*br*9.),wake*mix(.72,.46,dk));
 // the shore of the island in work lies in lamplight
 if(Ca>.004){vec2 cv=P.xz-Cu.xy;cv=vec2(cv.x*Cs2.x+cv.y*Cs2.y,cv.y*Cs2.x-cv.x*Cs2.y)/Cu.zw;float cr=dot(cv,cv),cm=exp(-cr*cr*1.6)*Ca,sh=exp(-sd*13.);col+=lamp*cm*sh*mix(.16,.20,dk)*(.80+.7*(w2.b-.5)+1.2*sl);}
 // foam: one edge that breathes, one line that comes in and dies
 if(sd<.30){vec2 o=vec2(2.5,0.)/(R*px);float mx=max(max(at(K,ku+o.xy).a,at(K,ku-o.xy).a),max(at(K,ku+vec2(0.,2.5/(R.y*px))).a,at(K,ku-vec2(0.,2.5/(R.y*px))).a));mx=clamp((mx-.2)/.8,0.,1.);sd=mix(sd,mx*mx*.9,step(.12,mx*mx*.9-sd)); // a roof or a tree before deep water is no shore
  vec4 nA=texture2D(N,P.xz*1.05+oB.xy*.2);float lb=texture2D(N,P.xz*2.7-oB.xy*.3).a,lc=max(nA.a,lb*.92);vec4 n0=texture2D(N,P.xz*.11+.3);
  float brt=sin(t*.52+n0.r*11.)*.5+sin(t*.31+n0.b*9.)*.5,ph=fract(t*.060+n0.r*2.7+n0.g),ln=mix(.16,.012,ph);
  float f1=ss(.034+.012*brt,.0,sd)*(.45+.55*ss(.35,.6,texture2D(N,P.xz*.6+oC.xy*3.).r)),f2=ss(.040,.0,abs(sd-ln))*sin(ph*3.1416)*.62;
  float fk=ss(.55,.99,lc*.66+.58*max(f1,f2))*step(.002,lm.b);vec3 fc2=foam*mix(.80,.34,dk)*(.72+.35*lc)+lamp*lm.r*.4*dk;col=mix(col,fc2,clamp(fk,0.,1.)*.86);}
 gl_FragColor=vec4(clamp(tone(col)+dith()*.008,0.,1.),1.);}`;

// the two joined, with the air between
const JOIN =
    HEAD +
    `uniform sampler2D K,Q;uniform float dk,comp,Qy,sx;uniform vec3 haze,lamp,sun;
void main(){vec2 u=gl_FragCoord.xy/R;vec4 k=at(K,u);vec3 w=at(Q,u).rgb;float ld=1.-ss(.03,.19,k.a);vec3 c=mix(w,k.rgb,ld);
 vec2 s=vec2(u.x,1.-u.y);float far=ss(mix(.42,.60,dk),-.12,s.y),side=ss(-.35,1.2,sx>0.?s.x:1.-s.x);
 c=mix(c,tone(haze),far*far*mix(.50,.34,dk)*mix(.62,1.,side));
 if(dk<.5)c+=tone(sun)*ss(1.15,.0,length((s-vec2(.5+sx*.55,-.05))*vec2(R.x/R.y*.8,1.)))*.10;
 c*=1.-mix(.07,.22,dk)*ss(.35,.8,length((s-.5)*vec2(.80,1.)));
 {float q=1.-ss(Qy-90.,Qy,s.y*R.y*px),up=ss(.75,-.10,s.y);c*=1.+mix(.04,.12,dk)*comp*q*(1.-.7*up);} // when all is written the sea lies a little lighter, no veil over it
 gl_FragColor=vec4(clamp(c+dith()*.008,0.,1.),1.);}`;

// objects, modelled once with the scene's own camera and light
const ATLAS =
    HEAD +
    `#if KD==8
uniform vec2 hoist; // where its arm points (0: over the house, 1: out to us) and how high its load hangs
uniform float hk,bl,fin; // the house of which kind is being built, how far it is (0 to 1), how far the tools are cleared away
#else
#define hk kd
#define fin 0.
#define bl 1.
#endif
uniform float sd,sty,dk;uniform vec4 cell;uniform vec3 S;uniform vec2 Cs;uniform vec3 leaf,leaf2,rock,wall,roof,wood,sun,sky,lamp;
#define kd float(KD)
float h1(float n){return fract(sin(n*91.7+sd*7.3)*4375.5);}
float smin(float a,float b,float k){float h=clamp(.5+.5*(b-a)/k,0.,1.);return mix(b,a,h)-k*h*(1.-h);}
float cap(vec3 p,vec3 a,vec3 b,float r){vec3 q=p-a,c=b-a;return length(q-c*clamp(dot(q,c)/dot(c,c),0.,1.))-r;}
float box(vec3 p,vec3 b){vec3 q=abs(p)-b;return length(max(q,0.))+min(max(q.x,max(q.y,q.z)),0.);}
float bump(vec3 p,float f){return sin(p.x*f+sin(p.z*f*.7)*1.3)*sin(p.y*f*1.1+1.+sin(p.x*f*.6))*sin(p.z*f*.95+2.);}
vec2 U(vec2 a,vec2 b){return a.x<b.x?a:b;}
vec2 tree(vec3 p,float H,float ty,float k){
 vec2 r=vec2(cap(p,vec3(0.,-.1,0.),vec3(.01,H*.5,0.),.016+.012*H),1.);float c;
 if(ty<.5){ // broad crown
  float w=H*.30;c=length((p-vec3(0.,H*.46,0.))/vec3(1.05,.86,1.05))-w;
  c=smin(c,length(p-vec3(w*.85*cos(k*6.),H*.38,w*.85*sin(k*6.)))-w*.66,.04);c=smin(c,length(p-vec3(-w*.95*cos(k*6.+.6),H*.44,-w*.7*sin(k*6.+.6)))-w*.60,.04);
  c=smin(c,length(p-vec3(w*.5*(k-.5),H*.78,w*.1))-w*.55,.04);c+=bump(p+k,30.)*.034+bump(p+k*2.,63.)*.012;}
 else if(ty<1.5){ // fir
  float y=clamp(p.y/H,0.,1.),q=fract(y*4.6+k),rr=H*.27*(1.-y)*(1.12-.42*q)+.004;c=max((length(p.xz)-rr-.014*sin(atan(p.z,p.x)*7.+y*30.))*.62,H*.16-p.y);c=max(c,p.y-H);}
 else { // stone pine: a flat crown on a bare stem
  r=vec2(cap(p,vec3(0.,-.1,0.),vec3(.05*(k-.5),H*.50,0.),.017+.010*H),1.);
  c=length((p-vec3(.05*(k-.5),H*.46,0.))/vec3(1.,.62,1.))-H*.40;c=min(c,length((p-vec3(H*.26,H*.34,.05))/vec3(1.,.7,1.))-H*.26);c*=.7;c+=bump(p+k,38.)*.016;}
 return U(r,vec2(c,2.+k*.0));}
vec2 house(vec3 p,vec3 b,float rh){
 float w=box(p-vec3(0.,b.y-.1,0.),vec3(b.x,b.y+.1,b.z))-.004;vec3 q=p-vec3(0.,2.*b.y,0.);
 float sl=rh/b.z,n=1./sqrt(1.+sl*sl);float g=max((q.y+abs(q.z)*sl-rh)*n,max(-q.y,abs(q.x)-b.x));
 float r=max(abs((q.y+abs(q.z)*sl-rh-.012)*n)-.016,max(abs(q.x)-b.x-.03,-q.y-.03));
 vec2 o=U(vec2(min(w,g),3.),vec2(r,4.));
 o=U(o,vec2(box(p-vec3(0.,.010,0.),vec3(b.x+.024,.022,b.z+.024))-.003,7.)); // it stands on a level course of stone
 return U(o,vec2(box(p-vec3(b.x*.45,2.*b.y+rh*.9,-b.z*.25),vec3(.028,.09,.028)),3.));}
float yaw(){return sd<-.3?.28:sd<.5?-.24:sd<1.3?.18:-.32;} // houses look at us, a little to one side or the other
float mir(){return sd>.5?-1.:1.;}
mat2 rot(float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c);}
vec2 map(vec3 p){vec2 r=vec2(9.,0.);

#if KD==0
 {float y=p.y;vec2 a=vec2(9.,3.);vec3 fl=vec3(0.,1.,0.); // eight town buildings that belong to no subject: towers and halls, lit from within. Each carries the same pennant: this one is finished. fl: where its pole stands
  if(sd<.5){ // a round tower
   float t=length(p.xz),an=mod(atan(p.z,p.x),1.0472)-.5236;a=vec2(max(t-mix(.150,.118,clamp(y/.62,0.,1.)),y-.62)*.95,3.);a=U(a,vec2(max(t-.150,abs(y-.63)-.020),7.));a=U(a,vec2(max(t-.185*(.94-y)/.29,max(y-.94,.645-y))*.8,4.));
   vec3 k=vec3(t*cos(an),y,t*sin(an));a=U(a,vec2(box(k-vec3(.124,.50,0.),vec3(.012,.060,.022)),6.));a=U(a,vec2(box(k-vec3(.136,.25,0.),vec3(.012,.048,.018)),6.));a=U(a,vec2(max(t-.20,abs(y)-.045),7.));fl=vec3(0.,.92,0.);}
  else if(sd<1.5){ // a great hall with a porch
   vec3 q=p;q.xz=rot(-.20)*q.xz;a=house(q,vec3(.33,.15,.165),.215);vec3 k=q-vec3(.02,0.,.17);a=U(a,house(k.zyx,vec3(.10,.125,.105),.14));a=U(a,vec2(box(k-vec3(0.,.12,.10),vec3(.036,.09,.010)),6.));
   k=q-vec3(0.,.165,.163);k.x=abs(k.x)-.225;a=U(a,vec2(box(k,vec3(.030,.062,.010)),6.));fl=vec3(-.27,.50,.055);}
  else if(sd<2.5){ // a hall with a square tower
   vec3 q=p;q.xz=rot(-.16)*q.xz;a=house(q-vec3(.14,0.,0.),vec3(.23,.13,.135),.17);vec3 k=q-vec3(-.17,0.,.02);a=U(a,vec2(box(k-vec3(0.,.27,0.),vec3(.100,.31,.100)),3.));a=U(a,vec2(box(k-vec3(0.,.59,0.),vec3(.122,.018,.122)),7.));
   a=U(a,vec2(max((max(abs(k.x),abs(k.z))-.128*(.80-y)/.20)*.72,.60-y),4.));a=U(a,vec2(box(k-vec3(0.,.47,0.),vec3(.040,.060,.103)),6.));a=U(a,vec2(box(k-vec3(0.,.20,0.),vec3(.026,.050,.103)),6.));vec3 m=q-vec3(.17,.13,.0);m.x=abs(m.x)-.085;a=U(a,vec2(box(m,vec3(.027,.055,.139)),6.));fl=vec3(-.165,.78,.0);}
  else if(sd<3.5){ // a gatehouse: two towers and the way between them
   vec3 q=p;q.xz=rot(-.18)*q.xz;vec3 k=vec3(abs(q.x)-.215,q.yz);a=vec2(box(k-vec3(0.,.26,0.),vec3(.090,.28,.100)),3.);a=U(a,vec2(max((max(abs(k.x),abs(k.z)-.01)-.122*(.74-y)/.20)*.72,.54-y),4.));
   float b=max(box(q-vec3(0.,.20,0.),vec3(.15,.20,.075)),-max(length(vec2(q.x,max(q.y-.17,0.)))-.090,-1.));a=U(a,vec2(b,3.));a=U(a,vec2(box(q-vec3(0.,.41,0.),vec3(.14,.020,.090)),4.));a=U(a,vec2(box(q-vec3(0.,.13,-.045),vec3(.088,.15,.012)),6.));
   a=U(a,vec2(box(k-vec3(0.,.40,0.),vec3(.026,.055,.103)),6.));a=U(a,vec2(box(k-vec3(0.,.19,0.),vec3(.020,.045,.103)),6.));fl=vec3(.205,.72,.045);}
  else if(sd<4.5){ // an open hall on pillars, lit from within
   vec3 q=p;q.xz=rot(-.22)*q.xz;a=vec2(box(q-vec3(0.,.03,0.),vec3(.37,.045,.225)),7.);a=U(a,vec2(box(q-vec3(0.,.22,-.02),vec3(.25,.14,.075)),6.));vec3 k=vec3(abs(q.x),q.y,abs(q.z));k.x=abs(k.x-.21)-.105;
   a=U(a,vec2(box(k-vec3(0.,.22,.165),vec3(.022,.16,.022)),3.));float g=max((q.y-.39+max(abs(q.z)*.95,(abs(q.x)-.17)*.95)-.205)*.70,.375-q.y);a=U(a,vec2(g,4.));a=U(a,vec2(box(q-vec3(0.,.37,0.),vec3(.375,.018,.205)),7.));fl=vec3(0.,.57,0.);}
  else if(sd<5.5){ // a round hall under a dome
   float t=length(p.xz);a=vec2(max(t-.235,y-.29),3.);a=U(a,vec2(max(t-.260,abs(y-.30)-.020),7.));a=U(a,vec2(max(length((p-vec3(0.,.31,0.))/vec3(1.,1.02,1.))-.228,.30-y),4.));a=U(a,vec2(max(t-.060,abs(y-.565)-.055),6.));a=U(a,vec2(max(t-.082*(.72-y)/.10,.62-y)*.7,4.));
   float an=mod(atan(p.z,p.x)+.39,.7854)-.3927;vec3 k=vec3(t*cos(an),y-.14,t*sin(an));a=U(a,vec2(box(k-vec3(.232,0.,0.),vec3(.010,.080,.030)),6.));a=U(a,vec2(max(t-.285,abs(y)-.035),7.));fl=vec3(0.,.70,0.);}
  else if(sd<6.5){ // a tower in three steps
   vec3 q=p;q.xz=rot(-.24)*q.xz;float s=max(abs(q.x),abs(q.z)),l=y<.31?0.:y<.55?1.:2.,z0=l*.245+(l>.5?.05:.0),b=.215-.060*l;a=vec2(max(s-.200,y-.28),3.);a=U(a,vec2(max(s-.142,y-.53),3.));a=U(a,vec2(max(s-.086,y-.74),3.));
   a=U(a,vec2(max(s-.224,abs(y-.285)-.022),7.));a=U(a,vec2(max(s-.164,abs(y-.535)-.020),7.));a=U(a,vec2(max((s-.140*(.92-y)/.20)*.80,.72-y),4.));
   vec2 c=abs(q.x)>abs(q.z)?vec2(abs(q.z),abs(q.x)):vec2(abs(q.x),abs(q.z));vec3 k=vec3(abs(c.x-.0)-.085,y-.14,c.y-.200);a=U(a,vec2(box(k,vec3(.026,.055,.008)),6.));a=U(a,vec2(box(vec3(abs(c.x)-.050,y-.43,c.y-.142),vec3(.022,.045,.008)),6.));a=U(a,vec2(box(vec3(c.x,y-.665,c.y-.086),vec3(.030,.040,.008)),6.));fl=vec3(0.,.90,0.);}
  else { // a tall square tower with a light under its roof
   vec3 q=p;q.xz=rot(-.26)*q.xz;float s=max(abs(q.x),abs(q.z));a=vec2(max(s-.115,y-.60),3.);a=U(a,vec2(max(s-.140,abs(y-.61)-.022),7.));
   a=U(a,vec2(max(max(abs(abs(q.x)-.092)-.022,abs(abs(q.z)-.092)-.022),abs(y-.72)-.11),3.));a=U(a,vec2(max(s-.060,abs(y-.71)-.075),6.));a=U(a,vec2(max((s-.158*(1.02-y)/.20)*.8,.82-y),4.));
   a=U(a,vec2(box(q-vec3(0.,.38,.110),vec3(.024,.055,.012)),6.));a=U(a,vec2(max(s-.17,abs(y)-.05),7.));fl=vec3(0.,1.0,0.);}
  r=U(a,vec2(cap(p,fl,fl+vec3(0.,.20,0.),.011),1.));{vec3 q=p-fl-vec3(.085,.150,.0);q.z+=.018*sin(q.x*26.);r=U(r,vec2(max(abs(q.z)-.008,max(abs(q.x)-.080,abs(q.y)-.046*(1.-.45*(q.x+.08)/.16)))*.8,4.));}}

#elif KD==1
 {vec3 q=p;q.xz=rot(yaw())*q.xz;if(sty>.5&&sty<1.5){r=house(q,vec3(.24,.14,.16),.075);vec3 k=q-vec3(-.26,0.,.03);r=U(r,vec2(box(k-vec3(0.,.09,0.),vec3(.10,.10,.12))-.004,3.));}
  else {r=house(q,vec3(.25,.115,.15),.17);vec3 k=q-vec3(-.02,0.,.17);if(sd>.5)r=U(r,house(k.zyx,vec3(.09,.09,.075),.09));}}

#elif KD==2
 {float M=mir();vec3 q=p-vec3(-.09*M,0.,-.05);q.xz=rot(yaw())*q.xz;float fl=sty>.5&&sty<1.5?.5:1.;r=house(q,vec3(.20,.165,.14),.15*fl);q-=vec3(.25*M,0.,.12);r=U(r,house(q.zyx*vec3(-1.,1.,1.),vec3(.14,.08,.10),.10*fl));}

#elif KD<6
 {float ty=kd-3.;
#if KD==5
  if(sty>.5&&sty<1.5&&sd<1.5){float y=clamp(p.y/.92,0.,1.);r=vec2((length(p.xz)-.075*sin(3.1416*pow(y,.55))-.008+bump(p,40.)*.012)*.7,2.);r.x=max(r.x,p.y-.92);} // cypress
  else
#endif
  r=tree(p,.60*(.86+.3*h1(sd+1.)),ty,h1(sd+20.));
  if(sd>1.5)r=U(r,tree(p-vec3(.17,0.,.10),.42,ty,h1(9.)));}

#elif KD==6
 {for(int i=0;i<4;i++){float f=float(i);vec3 o=vec3((h1(f)-.5)*.42,.03+.03*h1(f+4.),(h1(f+9.)-.5)*.30);r=U(r,vec2((length((p-o)/vec3(1.,.8,1.))-.075-.05*h1(f+2.)+bump(p+f,42.)*.016)*.75,2.));}}


#elif KD==7
 { // the first things ashore: a lantern on a post, two crates, a small tent
  r=vec2(cap(p,vec3(0.,-.05,0.),vec3(0.,.56,0.),.017),1.);r=U(r,vec2(cap(p,vec3(0.,.52,0.),vec3(.13,.55,.02),.012),1.));r=U(r,vec2(length((p-vec3(.13,.475,.02))/vec3(.85,1.1,.85))-.050,6.));
  vec3 q=p-vec3(-.27,0.,.02);q.xz=rot(-.30)*q.xz;r=U(r,vec2(max((abs(q.x)*1.25+q.y-.27)*.62,abs(q.z)-.17),3.));q=p-vec3(.24,.055,.10);q.xz=rot(.35)*q.xz;r=U(r,vec2(box(q,vec3(.075,.060,.060)),1.));q=p-vec3(.36,.045,.0);q.xz=rot(-.2)*q.xz;r=U(r,vec2(box(q,vec3(.055,.048,.055)),1.));}

#elif KD==8
 { // the house being written, and it is the very house that will stand here: a course of stone, the timber frame, walls that rise in it, the roof laid from one end to the other, last the wing beside it
  vec3 q=p;if(hk>1.5)q-=vec3(-.09*mir(),0.,-.05);q.xz=rot(yaw())*q.xz;float lo=sty>.5&&sty<1.5?1.:0.;vec3 b=hk<1.5?mix(vec3(.25,.115,.15),vec3(.24,.14,.16),lo):vec3(.20,.165,.14);float rh=hk<1.5?mix(.17,.075,lo):mix(.15,.075,lo),H=2.*b.y,sl=rh/b.z,n=1./sqrt(1.+sl*sl);
  r=vec2(box(q-vec3(0.,.010,0.),vec3(b.x+.024,.022,b.z+.024))-.003,7.);
  vec3 a=vec3(abs(q.x),q.y,abs(q.z));float c=b.x-.016,d=b.z-.016,T=H+rh-.014; // frame
  float w=min(cap(a,vec3(c,0.,d),vec3(c,H,d),.019),cap(a,vec3(0.,0.,d),vec3(0.,H,d),.017));w=min(w,min(cap(a,vec3(0.,H,d),vec3(c,H,d),.017),cap(a,vec3(c,H,0.),vec3(c,H,d),.016)));
  w=min(w,min(cap(vec3(abs(a.x-c*.5),a.yz),vec3(c*.5,H,d),vec3(c*.5,T,0.),.015),cap(a,vec3(0.,T,0.),vec3(c,T,0.),.016)));w=max(w,q.y-(T+.03)*ss(.03,.36,bl));r=U(r,vec2(w,1.));
  float wl=min(box(q-vec3(0.,b.y-.1,0.),vec3(b.x,b.y+.1,b.z))-.004,max((q.y-H+abs(q.z)*sl-rh)*n,max(H-q.y,abs(q.x)-b.x)));if(bl<.995)wl=max(wl,-box(q-vec3(0.,H*.5+.3,0.),vec3(b.x-.026,H*.5+.27,b.z-.026)));wl=max(wl,q.y-(T+.02)*ss(.24,.74,bl)-.010*sin(q.x*38.)*(1.-bl));r=U(r,vec2(wl,3.)); // walls
  float rf=max(abs((q.y-H+abs(q.z)*sl-rh-.012)*n)-.016,max(abs(q.x)-b.x-.03,H-q.y-.03));rf=max(rf,q.x-mix(-b.x-.06,b.x+.05,ss(.60,1.,bl)));r=U(r,vec2(rf,4.)); // roof
  r=U(r,vec2(max(box(q-vec3(b.x*.45,H+rh*.9,-b.z*.25),vec3(.028,.09,.028)),q.y-(H+rh+.09)*ss(.80,.97,bl)),3.));
  {float up=.42*ss(.66,.98,bl)-.01;vec2 v=vec2(9.,3.);if(hk<1.5&&lo>.5)v=vec2(box(q-vec3(-.26,.09,.03),vec3(.10,.10,.12))-.004,3.);else if(hk<1.5){if(sd>.5)v=house((q-vec3(-.02,0.,.17)).zyx,vec3(.09,.09,.075),.09);}else v=house((q-vec3(.25*mir(),0.,.12)).zyx*vec3(-1.,1.,1.),vec3(.14,.08,.10),.10*mix(1.,.5,lo));v.x=max(v.x,q.y-up);r=U(r,v);}
  if(fin<.98){float M=mir(),h=.80*(1.-fin);vec3 k=vec3(p.x*M,p.yz);vec3 j=k-vec3(-.44,0.,.10);j.xz=rot(hoist.x)*j.xz; // the hoist with its load, the lantern they work by, the timber that gets less
   float o=min(cap(j,vec3(0.),vec3(0.,.72,0.),.018),cap(j,vec3(-.07,.60,0.),vec3(.31,.78,0.),.015));o=min(o,cap(j,vec3(0.,.44,0.),vec3(.14,.69,0.),.011));o=min(o,min(cap(j,vec3(.28,.76,0.),vec3(.28,hoist.y,0.),.006),box(j-vec3(.28,hoist.y-.03,0.),vec3(.056,.034,.046))));
   o=min(o,cap(k,vec3(-.44,.50,.10),vec3(-.36,.50,.17),.010));for(int i=0;i<3;i++){float f=float(i);if(f<3.4*(1.-bl))o=min(o,box(k-vec3(.36,.022+.036*f,.27),vec3(.13-.02*f,.015,.045)));}
   r=U(r,vec2(max(o,p.y-h),1.));r=U(r,vec2(max(length((k-vec3(-.36,.445,.17))/vec3(.85,1.1,.85))-.045,p.y-h),6.));}}

#endif
 return r;}
// one loop and one call of the model: march, slopes, open sky, shadow (a second call would double the time it takes to compile)
void main(){vec2 u=(gl_FragCoord.xy-cell.xy)/cell.z;vec2 v=vec2((u.x-.5)*1.5,u.y*1.5-.33);
 vec3 f=vec3(0.,-Cs.y,-Cs.x),up=vec3(0.,Cs.x,-Cs.y);vec3 o=vec3(v.x,0.,0.)+up*v.y-f*2.2;
 float x=0.,g=0.,y=.02,sh=1.,ao=1.;vec2 m=vec2(0.);vec3 q=o,p=o,n=vec3(0.),k=vec3(0.);
 for(int i=0;i<170;i++){vec2 r=map(q);
  if(g<.5){if(r.x<.0018){g=1.;m=r;p=q;k=vec3(1.,-1.,-1.);q=p+k*.003;}else{x+=r.x*.8;q=o+f*x;if(q.y<0.){q-=f*(q.y/f.y);g=5.;m=vec2(0.,-1.);p=q;n=vec3(0.,1.,0.);q=p+n*.05;}else if(x>4.6)break;}}
  else if(g<1.5){n+=k*r.x;g=2.;k=vec3(-1.,-1.,1.);q=p+k*.003;}
  else if(g<2.5){n+=k*r.x;g=3.;k=vec3(-1.,1.,-1.);q=p+k*.003;}
  else if(g<3.5){n+=k*r.x;g=4.;k=vec3(1.);q=p+k*.003;}
  else if(g<4.5){n=normalize(n+k*r.x);g=5.;q=p+n*.05;}
  else if(g<5.5){ao-=(.05-r.x)*3.6;g=6.;q=p+n*.13;}
  else if(g<6.5){ao-=(.13-r.x)*2.2;g=7.;q=p+n*.006+S*y;}
  else{sh=min(sh,.5+4.5*r.x/y);y+=clamp(r.x,.012,.08);q=p+n*.006+S*y;if(sh<.0||y>1.6)break;}}
 if(g<.5||p.y<-.03){gl_FragColor=vec4(0.);return;}
 sh=clamp(sh,0.,1.);sh=sh*sh*(3.-2.*sh);
 if(m.y<0.){vec2 b=min(u,1.-u);gl_FragColor=vec4(0.,0.,0.,((1.-sh)*mix(.50,.55,dk)+(1.-clamp(ao,.2,1.))*.45)*ss(.0,.10,min(b.x,b.y)));return;} // the ground beside it: its own shadow, from the one sun or moon
 ao=clamp(ao,.15,1.)*mix(.62,1.,ss(-.01,.16,p.y));
 vec3 al=wall;float wrap=0.,e=0.;
 if(m.y<1.5)al=kd>6.5&&kd<8.5?mix(wood,wall,.42):wood*.7;else if(m.y<2.5){al=mix(leaf,leaf2,clamp(.25+.55*n.y*.5+.35*bump(p,9.)+(p.y-.4)*.4,0.,1.));wrap=.28;}
 else if(m.y<3.5)al=wall*(.92+.10*bump(p,30.));else if(m.y<4.5)al=roof*(.85+.15*sin(p.y*90.));else if(m.y<5.5)al=mix(rock*(.85+.3*bump(p,12.)),leaf,ss(.6,.95,n.y)*.40*ss(.05,.2,p.y));else if(m.y<6.5){al=wall;e=1.;}else if(m.y<7.5)al=mix(rock,wall,.35)*(.86+.12*bump(p,34.));else al=wood*.35;
 float raw=0.;if(m.y>2.5&&m.y<3.5&&hk>.5&&hk<2.5&&n.y<.5){ // windows
  vec3 q=p;if(hk>1.5)q-=vec3(-.09*mir(),0.,-.05);q.xz=rot(yaw())*q.xz;float H=hk<1.5?.125:.17;vec2 w=vec2(abs(n.z)>.5?q.x:q.z,q.y);w.x=abs(w.x)-.105;
  if(hk<1.5||p.x*mir()<.12){float wi=step(max(abs(w.x)-.036,abs(w.y-H*1.05)-.05),0.);raw=wi*step(p.y,.4);if(kd<7.5||fin>.9)e=max(e,raw);}}
 float nl=dot(n,S);nl=max((nl+wrap)/(1.+wrap),0.);
 vec3 c=al*(sun*nl*1.35*mix(sh,1.,wrap*.3)+sky*(.62+.38*n.y)*ao+sun*al*.10*ao);
 if(m.y>1.5&&m.y<2.5)c+=leaf2*sun*pow(clamp(1.+dot(n,f),0.,1.),3.)*.22*sh;
 if(raw>.5&&e<.5)c*=.16; // an opening that has no window yet
 if(kd>6.5&&kd<8.5&&e<.5){vec3 lp=(kd<7.5?vec3(.13,.475,.06):vec3(-.36*mir(),.445,.22))-p;float l2=dot(lp,lp);c+=al*lamp*(.30+.70*max(dot(n,normalize(lp)),0.))*mix(.10,.17,dk)/(l2+.05)*(1.-fin);
  if(kd>7.5){lp=vec3(.04,.12,.0)-p;l2=dot(lp,lp);c+=al*lamp*max(dot(n,normalize(lp)),0.)*mix(.02,.045,dk)/(l2+.02)*(1.-fin)*(1.-bl*.6);}} // the lantern they work by lights the front, a second one the inside
 if(dk>.5&&hk<2.5&&m.y>2.5&&m.y<4.5)c+=al*lamp*(.07+.16*exp(-p.y*7.))*(.5+.5*n.z+.3*abs(n.x))*(kd>7.5?fin:1.);
 if(kd>6.5&&kd<8.5&&m.y<1.5)c=max(c,al*mix(vec3(.62,.62,.60),vec3(.26,.31,.38),dk)*(.55+.45*n.y)); // new timber is seen by night too
 if(e>.5)c=mix(lamp*1.25,lamp*1.6,dk);
 gl_FragColor=vec4(tone(c),1.);}`;

// the boat, drawn live: it turns, it rides the water, its lantern lights its own sail. A gaff-rigged dinghy: a planked
// hull with a light rail, a mainsail of six cloths that fills with the wind, a jib, somebody in a straw hat at the stern.
// Its shape is written out once: the loops end by a uniform (`turns`, above every bound), or a compiler unrolls
// them into dozens of copies of `map`, which took three seconds the first time a browser met them.
// What a point belongs to: 1 planks, 2 rail and trim, 3 spars, 4 mainsail, 5 jib, 6 lantern glass, 7 inside, 8 coat, 9 face, 10 hat, 11 pennant, 12 iron.
const BOAT =
    HEAD +
    CAM +
    MAPF +
    `uniform vec4 Bo,Bw;uniform vec2 Sl;uniform float occ,tt,slack;uniform int turns;uniform sampler2D K;uniform vec3 S,sail,wood,wall,roof,sand,sun,sky,lamp;uniform float dk,hv;
float cap(vec3 p,vec3 a,vec3 b,float r){vec3 q=p-a,c=b-a;return length(q-c*clamp(dot(q,c)/dot(c,c),0.,1.))-r;}
vec2 U(vec2 a,vec2 b){return a.x<b.x?a:b;}
float side(vec2 p,vec2 a,vec2 b){vec2 d=normalize(b-a);return dot(p-a,vec2(d.y,-d.x));} // over nought right of the line from a to b
float full(){return -Sl.y*inversesqrt(Sl.y*Sl.y+.05)*(1.-slack*(.55+.16*sin(tt*1.3)));} // the sails fill away from the wind, and empty as the boom goes over
vec3 boom(vec3 p){vec3 f=vec3(p.x-.07,p.y,p.z);f.xz=vec2(Sl.x*f.x+Sl.y*f.z,Sl.x*f.z-Sl.y*f.x);return f;}
vec2 map(vec3 p){
 float y=p.y,x=p.x,bow=.400+.42*clamp(y+.04,0.,.22),t=max(x>0.?x/bow:-x/.47,1e-4),az=abs(p.z);
 float sheer=.098+.080*t*t+(x>0.?.050*t*t:0.),
  beam=.158*(x>0.?1.-pow(min(t,1.),2.3):1.-.34*pow(min(t,1.),2.6)),w=beam*mix(.30,1.,sqrt(clamp((y+.10)/.19,0.,1.)));
 float skin=(az-w)*.80,hl=max(max(skin,y-sheer),max(max(-.415-x-.12*y,-y-.10),(x-bow)*.75));
 float hold=max(max((az-w+.026)*.80,x-.235),max(-.385-x,.040-y)); // open from the stern to the foredeck
 vec2 r=vec2(max(hl,-hold),1.);if(-hold>hl-.004&&y<sheer-.006)r.y=7.;
 r=U(r,vec2(max(max(abs(y-sheer)-.013,abs(az-beam)-.014),max(x-.47,-.43-x))*.75,2.));
 r=U(r,vec2(max(max(abs(y-.088)-.008,abs(abs(x+.10)-.12)-.026),az-w+.012)*.9,2.)); // two thwarts
 r=U(r,vec2(cap(p,vec3(.07,.0,0.),vec3(.055,1.04,0.),.0135-.006*clamp(y,0.,1.)),3.));
 r=U(r,vec2(cap(p,vec3(.40,.215,0.),vec3(.545,.262,0.),.009),3.)); // bowsprit
 vec3 f=boom(p);float ux=-f.x,fu=full();
 r=U(r,vec2(cap(f,vec3(.0,.262,0.),vec3(-.50,.290,0.),.0105),3.));
 r=U(r,vec2(cap(f,vec3(.0,.733,0.),vec3(-.357,.985,.045*fu),.0095),3.));
 vec2 m=vec2(ux,y);float v=clamp((y-.28)/.60,0.,1.),
  cut=max(max(.014-ux,side(m,vec2(0.,.285),vec2(.475,.310))),max(side(m,vec2(.475,.310),vec2(.345,.965))-.020*sin(v*3.1416),side(m,vec2(.345,.965),vec2(0.,.720)))),
  leech=mix(.475,.35,v),q=clamp(ux/leech,1e-4,1.),hd=clamp((y-.285)/(.435+.71*clamp(ux,0.,.345)),0.,1.),bl=fu*(.115+.004*sin(tt*2.1))*sin(3.1416*pow(q,.72))*(1.-hd*hd*hd)+.045*fu*hd*q;
 r=U(r,vec2(max(cut,abs(f.z-bl)-.0045)*.66,4.));
 // the jib: from the bowsprit to the mast, its sheet on the side of the boom
 float jy=clamp((y-.235)/.60,0.,1.),lx=mix(.520,.085,jy),jl=.335*(1.-jy)+.004,ju=lx-x,jq=clamp(ju/jl,1e-4,1.),jz=fu*(jq*.085*(1.-jy)+.050*sin(3.1416*pow(jq,.8))*(1.-jy));
 float jc=max(max(-ju*.82,(ju-jl+.016*sin(jy*3.1416))*.92),max(.235+.030*jq-y,y-.835));
 r=U(r,vec2(max(jc,abs(p.z-jz)-.0045)*.66,5.));
 // the pennant streams with the wind, not with the boat
 {vec3 g=boom(p);float gu=-g.x,k=clamp(gu/.15,0.,1.);r=U(r,vec2(max(max(-gu,gu-.15),max(abs(y-1.005+.012*k)-.030*(1.-k)-.003,abs(g.z-.016*k*sin(gu*42.-tt*7.))-.004))*.6,11.));}
 // the one who writes, at the stern, one arm on the tiller
 if(x<-.05&&y<.42){vec3 k=p-vec3(-.265,0.,.0);
  float hy=clamp((k.y-.07)/.14,0.,1.),bd=max(length(k.xz*vec2(1.,.86))-mix(.058,.033,hy*hy),abs(k.y-.140)-.072)*.8;r=U(r,vec2(bd,8.));
  r=U(r,vec2(cap(p,vec3(-.262,.180,.038),vec3(-.335,.135,.012),.0145),8.));
  r=U(r,vec2(length(k-vec3(.004,.238,0.))-.0335,9.));
  vec3 a=k-vec3(.004,.256,0.);a.y-=.10*a.x;r=U(r,vec2(max(length(a.xz)-.060,abs(a.y)-.0065)*.9,10.));r=U(r,vec2((length(a/vec3(1.,.95,1.))-.034)*.9,10.));
  r=U(r,vec2(cap(p,vec3(-.335,.130,.0),vec3(-.43,.125,0.),.008),3.));
  // the lantern hangs from an iron hook on the stern
  r=U(r,vec2(min(cap(p,vec3(-.405,.10,0.),vec3(-.425,.330,0.),.0070),cap(p,vec3(-.425,.330,0.),vec3(-.455,.322,0.),.0065)),12.));
  vec3 l=p-vec3(-.455,.270,0.);float lr=length(l.xz);r=U(r,vec2(max(lr-.0235,abs(l.y)-.027),6.));
  r=U(r,vec2(min(max(lr-.031+.55*max(l.y-.027,0.),abs(l.y-.036)-.010),max(lr-.029,abs(l.y+.031)-.006)),12.));}
 else r.x=min(r.x,max(x+.05,y-.42)+.08); // from out here a ray goes no further than to where they may begin
 return r;}
// is there land between this point of the boat and us, low enough that it, or a house on it, stands in the way
float front(vec2 s,float d){vec3 r=normalize(ray(s)),p=E+r*d;for(int i=1;i<11;i++){vec3 q=p-r*(.045*float(i));float g=hh(q.xz);if(g>.004&&q.y<g+.15)return 1.;}return 0.;}
vec4 one(vec2 s){vec3 rd=normalize(ray(s)),ro=E-vec3(Bo.x,Bo.y,Bo.z);
 float a=-Bo.w,c=cos(a),sn=sin(a);mat2 m=mat2(c,-sn,sn,c);ro.xz=m*ro.xz;rd.xz=m*rd.xz;
 float ro2=Bw.y,cr=cos(ro2),sr=sin(ro2);mat2 rl=mat2(cr,-sr,sr,cr);ro.yz=rl*ro.yz;rd.yz=rl*rd.yz;float cp=cos(Bw.z),sp=sin(Bw.z);mat2 rp=mat2(cp,-sp,sp,cp);ro.xy=rp*ro.xy;rd.xy=rp*rd.xy;
 ro/=Bw.x;ro.y-=.42;float t0=-dot(ro,rd),miss=length(ro+rd*t0);ro.y+=.42;if(miss>.80)return vec4(0.);
 float pa=px/Cm.z*length(ro)*.5,x=t0-.80,end=t0+.80,mn=9.;vec3 q=ro+rd*x,qn=q;vec2 h=vec2(0.),hn=h; // pa: half a point of the screen, there
 for(int i=0;i<80;i++){if(i>=turns)break;h=map(q);if(h.x<mn){mn=h.x;qn=q;hn=h;}if(h.x<pa*.12)break;x+=h.x*.88;q=ro+rd*x;if(x>end)break;}
 // an edge that only touches this ray counts for the part it covers, so thin spars and the sail's rim have no steps
 float al0=ss(pa*.95,pa*.12,mn);if(al0<.01||qn.y<-.030)return vec4(0.);q=qn;h=hn;
 if(occ>.01&&texture2D(K,vec2(s.x/(R.x*px),1.-s.y/(R.y*px))).a<.10&&front(s,length(q-ro)*Bw.x)>.5)return vec4(0.); // behind an island: what stands there hides it, never the island behind the boat
 vec3 n=vec3(0.);for(int i=0;i<6;i++){if(i>=turns)break;float k=float(i),g=mod(k,2.)*2.-1.;vec3 d=vec3(k<2.?g:0.,k>1.5&&k<4.?g:0.,k>3.5?g:0.);n+=d*map(q+d*.004).x;}n=normalize(n+1e-5);
 vec3 S2=S;S2.xz=m*S2.xz;S2.yz=rl*S2.yz;S2.xy=rp*S2.xy;
 // its own shadow: the sail's on the hull, the hull's inside it
 float sh=1.,e=.03;vec3 o=q+n*.014;for(int i=0;i<16;i++){if(i>=turns)break;float d=map(o+S2*e).x;sh=min(sh,.5+7.*d/e*.5);e+=clamp(d,.016,.09);if(sh<.02||e>.9)break;}sh=ss(0.,1.,sh);
 float id=h.y;bool cloth=id>3.5&&id<5.5;vec3 al=wood;
 if(id<1.5){float pl=(q.y+.02-.09*q.x*q.x)*30.;al=mix(wood*1.35,sand*wood*3.2,.35)*(.86+.14*ss(.0,.16,abs(fract(pl)-.5)));al=mix(roof*.55+wood*.35,al,ss(.022,.030,q.y-.02*q.x*q.x));} // planks over a painted foot
 else if(id<2.5)al=wall*.96;
 else if(id<3.5)al=mix(wood*1.25,sand,.25);
 else if(id<4.5){vec3 f=boom(q);float k=(f.y-.285+.30*f.x*.12)*9.2,sm=abs(fract(k)-.5);al=mix(wall,sail,.10);if(k>4.&&k<5.)al=mix(roof,sail,.25);al*=1.-.20*ss(.44,.5,sm);al*=1.-.10*ss(.03,.0,-f.x-.012);}
 else if(id<5.5)al=mix(wall,sail,.22)*(1.-.14*ss(.42,.5,abs(fract((q.y-.23)*7.5)-.5)));
 else if(id<7.5)al=mix(wood,sand,.30)*.85;
 else if(id<8.5)al=mix(sail*.55,vec3(.04,.10,.17),.55);
 else if(id<9.5)al=sand*vec3(.86,.60,.45);
 else if(id<10.5)al=sand*vec3(1.,.86,.55);
 else if(id<11.5)al=roof*1.1;
 else al=vec3(.035,.035,.04);
 float nl=dot(n,S2);if(cloth&&dot(n,rd)>0.)n=-n;
 float lit=max(nl,0.),thru=0.;if(cloth){lit=max(dot(n,S2),0.);thru=max(-dot(n,S2),0.);} // light that falls on the far side of a sail comes through it, warmer and weaker
 float open=id>6.5&&id<7.5?mix(.35,.9,ss(.03,.13,q.y)):mix(.62,1.,ss(-.02,.10,q.y)); // little sky is seen from inside the hull
 vec3 co=al*(sun*lit*1.35*mix(sh,1.,cloth?.35:.12)+sun*vec3(1.,.90,.74)*thru*.62+sky*(.58+.42*n.y)*open+sun*sand*.07*open);
 vec3 lp=vec3(-.455,.270,.0)-q;float ld=dot(lp,lp),gn=max(dot(n,normalize(lp)),0.);
 co+=al*lamp*Bw.w*(cloth?.40+.60*gn:.12+.88*gn)*mix(.035,cloth?.20:.12,dk)/(ld+.05);
 if(id>5.5&&id<6.5)co=lamp*mix(1.05,1.9,dk)*mix(.35,1.,Bw.w);
 co*=mix(.55,1.,ss(-.03,.035,q.y));
 return vec4(tone(co),1.)*al0*ss(-.030,-.012,q.y);}
void main(){vec2 s=vec2(gl_FragCoord.x,R.y-gl_FragCoord.y)*px;vec4 c=vec4(0.);for(int i=0;i<4;i++){if(i>=turns)break;c+=one(s+(i==0?vec2(-.125,-.375):i==1?vec2(.375,-.125):i==2?vec2(.125,.375):vec2(-.375,.125))*px);}if(c.a<.004)discard;gl_FragColor=c*.25*hv;}`; // hv: with motion reduced it comes in by a fade

const QV =
    'attribute vec2 a;attribute vec4 b;varying vec2 u;varying vec4 v;uniform vec2 V;void main(){u=b.xy;v=vec4(b.zw,a.y/V.y,0.);gl_Position=vec4(a.x/V.x*2.-1.,1.-a.y/V.y*2.,0.,1.);}';
const QF =
    HEAD +
    `uniform sampler2D A;uniform vec3 lamp,foam,calmc,calmb,sign;uniform float mode,dk,glow;varying vec2 u;varying vec4 v;
void main(){if(mode<.5){vec4 c=texture2D(A,u,-.7);gl_FragColor=vec4(c.rgb*v.y,c.a)*v.x;}
 else if(mode<1.5&&v.y<0.){vec2 q=u*2.-1.;float r=dot(q,q),k=max(0.,exp(-r*4.2)-.015)*.62*v.x;gl_FragColor=vec4(tone(lamp)*k,k);} // by day lamplight is a warm colour on the ground, more light on a bright one is not seen
 else if(mode<1.5){vec2 q=u*2.-1.;float r=dot(q,q),g=max(0.,exp(-r*5.)-.0067)*mix(.30,.42,dk)+exp(-r*70.)*.95*v.y;gl_FragColor=vec4(tone(lamp)*g*v.x+(1.-tone(lamp))*exp(-r*170.)*.7*v.x*v.y,(1.-dk)*exp(-r*70.)*.5*v.x*v.y);}
 else if(mode<2.5)gl_FragColor=texture2D(A,u)*v.x;
 else if(mode>3.5){float W=floor(v.y/2048.),K=v.y-W*2048.;vec2 f=vec2(min(62.,W),K*.92);float a=1.-ss(0.,1.,length(max(abs(u)-vec2(W,K)+f,0.)/f));a*=v.x;gl_FragColor=vec4(tone(mix(calmc,calmb,ss(.30,.72,v.z)))*a,a);} // the patch of calm water a name lies on: it has the colour the sea has at that height of the picture and no edge; u in px from its middle, v.y holds half width and half height
 else if(mode>2.6&&v.y>9.){float W=floor(v.y/2048.),K=(v.y-W*2048.)*.1;vec2 q=abs(u)-vec2(W*.1,K)+K;float d=length(max(q,0.))+min(max(q.x,q.y),0.)-K,a=ss(.6,-.6,d)*v.x,k=exp(-max(d,0.)*max(d,0.)*.03)*.35*v.x*(1.-a)*glow;gl_FragColor=vec4(tone(sign)*(a+k),a+k*.5);} // the plate under the count of the phase in work
 else{float r=length(u*2.-1.),a=ss(1.,.45,r)*v.x;gl_FragColor=vec4(tone(mix(mix(calmc*calmc*.45,foam*.80,dk),lamp,v.y))*a,a);}}`;

// the tide it comes in on and leaves by. Coming in it breaks out of the button, opens to the width of the page beside it, and from there one uneven front
// runs up, foaming, as the water of the first entry does. Leaving (Go) it is one front over the whole width
const IN =
    HEAD +
    `uniform sampler2D T,W,N;uniform vec4 O,Ex;uniform vec2 Gv;uniform vec3 Wv;uniform float t,Rd,dk,Lp,Go;uniform vec3 Bc,c0,c1,c2,c3,foam,glit,acc;
void main(){vec2 s=vec2(gl_FragCoord.x,R.y-gl_FragCoord.y)*px,v=s-O.xy;
 float up=mix(ss(.02,.14,t),ss(.12,.42,t),Go),d;
 if(Go>.5){vec2 b=O.zw+Gv,q=abs(v)-b;d=length(max(q,0.))+min(max(q.x,q.y),0.);
  d+=((texture2D(N,vec2(s.x*.00062+.1,t*.10+s.y*.0003)).b-.5)*26.+(texture2D(N,vec2(s.x*.0021+.4,s.y*.0006-t*.16)).r-.5)*13.+(texture2D(N,vec2(s.x*.0085,s.y*.004+t*.1)).r-.5)*3.)*up;}
 else{vec2 q=abs(v)-O.zw+Rd,m=vec2(v.x,-v.y),ax=mix(Ex.xw,Ex.yz,.5+.5*m*inversesqrt(m*m+.35*m.yx*m.yx+1.)),e;
  // on a wide page it runs out along the floor before it rises: a mound with long flanks, never a box with walls. h01: 0 at its top, 1 at the foot of the page
  float wd=step(R.y*.8,R.x)*ss(.035,.09,t),H=Ex.z+R.y*px-O.y,h01=clamp((Ex.z-m.y)/H,0.,1.),tw=mix(.45,1.9,ss(.09,.34,t)),sp=mix(1.,mix(tw,2.8,h01),wd);if(m.y>0.)ax.y=mix(ax.y,Ex.z,wd);e=m/vec2(ax.x*sp,ax.y);
  float bt=length(max(q,0.))+min(max(q.x,q.y),0.)-Rd,l=length(e)+1e-4,k=(1.-l)*l/(length(vec2(e.x/(ax.x*sp),e.y/ax.y+e.x*e.x*wd*(2.8-tw)/(H*sp)*step(.001,h01)*step(h01,.999)))+1e-6);
  // its waves: small ones while it is small, and they run up faster than it does
  vec2 p=(m-vec2(0.,Wv.z))*Wv.x;float n=(texture2D(W,p*.00062+vec2(.31,.12+t*.05)).b-.5)*.95+(texture2D(W,p*.0019+vec2(.1-t*.08,.6)).b-.5)*.62+(texture2D(N,p*.0058+.7).r-.5)*.16;
  n=mix(min(n,.45),min(n,-.12),ss(.10,.55,-k/Wv.y))*Wv.y*ss(0.,.1,t); // so far out a wave would lie on the page as a drop by itself
  d=min(bt,-k-n);}
 float e=Go>.5?-d:min(-d,max(Ex.z*.6,60.)); // e: how far behind the edge, px; no deeper anywhere than well below the front, or a wedge shows over the button
 vec4 o=vec4(0.);float sh=exp(-max(d,0.)/mix(9.,26.,up))*ss(.0,.10,t);o=vec4(vec3(0.),mix(.15,.42,dk)*sh*step(0.,d));
 if(e>-1.){float th=ss(0.,150.,e);vec4 w=texture2D(W,vec2(s.x*.0026,s.y*.0052+t*.55)),w2=texture2D(W,vec2(s.x*.0061+.3,s.y*.0125+t*1.1));
  vec2 g=(w.rg-.5)*.6+(w2.rg-.5)*.5;float home=ss(.70,.97,t),run=exp(-e/260.)*up*(1.-home); // home: at its end the tide is the sea itself, so nothing changes when the sea takes over
  
  vec2 off=(g*mix(2.,14.,run)+vec2(0.,1.)*(1.-th)*14.*up)*(1.-ss(.62,.96,t))*ss(Bc.z*.75,Bc.z*1.7,length(s-Bc.xy)); // the boat is seen whole: the water does not bend it
  vec3 c=lin(texture2D(T,clamp((s+off)/(R*px),0.,1.)*vec2(1.,-1.)+vec2(0.,1.)).rgb);
  vec3 body=mix(c2,c3,.35+.3*w.b);c=mix(body,c,max(home,min(1.,ss(.08,.45,t)*ss(20.,300.,e)+.12)));
  c*=1.+(g.y*1.5+g.x*.5)*run*.7;                                // the backs of the small waves that run up behind it
  float face=ss(Lp*mix(.35+1.3*w.b,1.,Go),6.,e)*up;c=mix(c,mix(c1,c0,.35)*mix(.92,.80,dk),face*.72);  // the thin lip lets the light through
  c=mix(c,acc*(1.+.35*ss(.0,.09,t)*ss(-1.,1.,-v.y/O.w)+g.y*1.2*ss(.0,.1,t)),mix(ss(.16,.03,t),0.,Go)); // the button's own colour is the first water
  float la=max(texture2D(N,vec2(s.x*.0050,s.y*.0068+t*.22)).a,texture2D(N,vec2(s.x*.0117,s.y*.0150+t*.40)).a*.92);
  float br=mix(ss(.30,.60,texture2D(N,vec2(s.x*.0024+.2,s.y*.0028+t*.25)).b)*ss(1.05,.55,t),0.,Go),f=ss(.62,mix(1.05,.92,br),la*.55+.60*exp(-e/(5.+34.*br)))*up; // br: where the front breaks, its foam lies broad
  c=mix(c,foam*(.62+.38*la)*mix(1.,.72,dk),f*.88);
  c+=glit*ss(2.4,.0,abs(e-2.))*mix(.22,.35,dk);
  c*=1.-.14*ss(10.,.0,abs(e-15.))*(1.-f)*up;
  float a=ss(-.8,.8,e);vec4 k=vec4(tone(c)*a,a);o=k+o*(1.-k.a);}
 gl_FragColor=vec4(clamp(o.rgb+dith()*.006*o.a,0.,1.),o.a);}`;

export {
    VS, BAKE, BASE, WATER, JOIN, ATLAS, BOAT, QV, QF, IN,
};
