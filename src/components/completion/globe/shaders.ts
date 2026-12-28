/**
 * The globe's shaders (WebGL2).
 *
 * The outlines are not drawn as lines. They are written once into cube maps as
 * distances: to the coast, to the border of a country, to the border of a field.
 * The picture then reads the distance at every pixel, so a coast is sharp at any
 * height of the camera and there is no geometry to redraw each frame.
 */
import { FILL_POINTS, FRONT } from './fill';

const HEAD = '#version 300 es\nprecision highp float;\n';
const FRAG = `${HEAD}precision highp samplerCube;\nout vec4 o;\n`;
/** The camera: its place, its axes, its focal length, the frame and where its middle falls. */
const CAMERA = 'uniform vec3 C,X,Y,Z;uniform float f;uniform vec2 res,shift;\n';
/** A corner of a quad, -1 to 1. */
const CORNER = 'vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.';

/** One stretch of an outline, widened to R on every side, seen from the globe's middle. */
export const LINE_V = `${HEAD}in vec3 a,b;uniform float R;uniform mat3 F;out vec3 v,A,B;
void main(){
  vec2 c=${CORNER};
  vec3 d=normalize(b-a),N=normalize(cross(a,d));
  v=(c.x<0.?a-d*R:b+d*R)+N*c.y*R;A=a;B=b;
  vec3 q=F*v;gl_Position=vec4(q.xy,0.,q.z);
}`;
export const LINE_F = `${FRAG}in vec3 v,A,B;uniform float R;
void main(){
  vec3 n=normalize(v),e=B-A;
  o=vec4(1.-length(n-A-e*clamp(dot(n-A,e)/dot(e,e),0.,1.))/R);
}`;

export const FAN_V = `${HEAD}in vec3 a;uniform mat3 F;void main(){vec3 q=F*a;gl_Position=vec4(q.xy,0.,q.z);}`;
export const FLAT_F = `${FRAG}uniform vec4 col;void main(){o=col;}`;
export const QUAD_V = `${HEAD}out vec2 u;void main(){u=${CORNER};gl_Position=vec4(u,0.,1.);}`;

/** Fine and wide distances become one signed field; or, with `rough`, the height of the ground. */
export const FIELD_F = `${FRAG}in vec2 u;uniform mat3 F;uniform samplerCube A,W;uniform bool rough;
float hash(vec3 p){p=fract(p*.3183+.1)*17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float noise(vec3 x){
  vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);float v=0.;
  for(int k=0;k<8;k++){vec3 c=vec3(k&1,(k>>1)&1,k>>2),w=mix(1.-f,f,c);v+=w.x*w.y*w.z*hash(i+c);}
  return v;
}
void main(){
  vec3 n=normalize(transpose(F)*vec3(u,1.));
  vec4 a=textureLod(A,n,0.);
  float m=a.a>.5?1.:-1.,w=textureLod(W,n,0.).r;
  if(!rough){o=vec4(.5+.5*m*(1.-a.r),.5+.5*m*(1.-w),1.-a.b,1.-a.g);return;}
  vec3 p=n*9.+20.;float r=0.,g=.5;
  for(int i=0;i<5;i++){float q=1.-abs(noise(p)*2.-1.);r+=g*q*q;g*=.5;p=p*2.07+3.;}
  float h=(smoothstep(-.12,.42,(1.-a.r)*.8*m)*.5+r*2.1*smoothstep(.2,4.2,(1.-w)*8.*m))/2.7*255.;
  o=vec4(floor(h)/255.,fract(h),0.,1.);
}`;

/** The slope of that height, for the light to fall on. */
export const SLOPE_F = `${FRAG}in vec2 u;uniform mat3 F;uniform highp sampler2D T;uniform float N;
float h(ivec2 p){vec2 v=texelFetch(T,p,0).rg;return (v.x*255.+v.y)/255.*2.7;}
vec3 at(ivec2 p){return normalize(transpose(F)*vec3((vec2(p)+.5)/N*2.-1.,1.));}
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy),e=ivec2(N)-1;
  ivec2 x0=max(p-ivec2(1,0),ivec2(0)),x1=min(p+ivec2(1,0),e),y0=max(p-ivec2(0,1),ivec2(0)),y1=min(p+ivec2(0,1),e);
  vec3 X=at(x1)-at(x0),Y=at(y1)-at(y0);
  float a=dot(X,X),b=dot(X,Y),c=dot(Y,Y),q=h(x1)-h(x0),r=h(y1)-h(y0);
  vec3 g=(X*(c*q-b*r)+Y*(a*r-b*q))/(a*c-b*b)*.0022;
  o=vec4(.5+.5*clamp(g*1.6,-1.,1.),clamp(h(p)/2.6,0.,1.));
}`;

/**
 * The planet, one ray per pixel. Textures: A distances (coast near and far, field,
 * country), N slope and height, I who owns the land, O closeness to the course's
 * own coast, D one column per field (how it fills, study time, skipped, the line
 * through it) and per country (ground).
 */
export const GLOBE_F = `${FRAG}${CAMERA}
#define OWN_LIGHT 1.35
#define OWN_TINT .7
#define OTHER_LAND vec3(.57,.58,.59)
#define POINTS ${FILL_POINTS}
#define FRONT ${FRONT.toFixed(3)}
in vec2 u;
uniform samplerCube A,N,I,O;uniform highp sampler2D D;
uniform vec3 land,hi,sea,shallow,plain,air,sky,bg,key,fil,L,H,E;
uniform float px,fill,done,cover,all,dark,rest,wave,wf,headOn,sink;
const float RA=.8,RW=8.;
void main(){
  vec2 p=(u*vec2(.5,-.5)+.5)*res;
  vec3 d=normalize(X*(p.x-shift.x)-Y*(p.y-shift.y)-Z*f);
  float b=-dot(C,d);vec3 q=C+b*d;float m2=dot(q,q),m=sqrt(m2),ppu=f/max(b,.001);
  float edge=clamp((1.-m)*ppu+.5,0.,1.),th=sqrt(max(1.-m2,0.)),dist=b-th;
  vec3 n=normalize(q-d*th);
  float ndv=max(dot(n,-d),.0001);

  // The sky, and on a light page the globe's shadow on it.
  vec2 mid=shift+vec2(dot(-C,X),-dot(-C,Y))*f/max(dot(C,Z),.001);
  vec2 r2=(p-mid)*sqrt(max(dot(C,C)-1.,.001))/f;
  vec3 back=mix(sky,bg,rest);
  if(dark>.5){
    float lit=clamp(dot(normalize(q),L)*.5+.62,0.,1.2);
    back+=air*(exp(-(m-1.)*24.)*.22+exp(-(m-1.)*4.)*.045)*lit*step(1.,m+.01)*mix(1.,.7,rest);
  }else{
    back=mix(back,vec3(1.),exp(-(m-1.)*7.)*.55*(1.-rest)*step(1.,m+.01));
    float s=length(r2-vec2(.10,.17));
    back*=1.-rest*(.2*smoothstep(1.24,.84,s)+.08*smoothstep(1.8,.8,s))*vec3(1.,.9,.8);
  }

  // The surface: signed distance to the coast in degrees, and the size of a pixel there.
  vec4 a=texture(A,n,-.6),g=texture(N,n,-.5);
  float sd=(a.r-.5)*2.*RA,wd=(a.g-.5)*2.*RW,pd=dist/f*57.3/max(ndv,.12)*px;
  float aa=pd*.75,ln=smoothstep(-aa,aa,sd);
  vec3 gr=(g.rgb-.5)*2.;
  // Close to a coast the owner is asked for a little inland, where it is certain.
  vec4 id=texture(I,normalize(n+normalize(gr-n*dot(gr,n)+1e-5)*.0021*(1.-smoothstep(.02,.2,sd))));
  vec3 nn=normalize(n-gr*mix(1.,.85,dark));
  float dl=dot(nn,L),flatL=dot(n,L),term=smoothstep(-.35,.75,flatL);
  float sh=texture(A,normalize(n+(L-n*flatL)*.013)).r,shade=(1.-ln)*smoothstep(.12,.62,sh)*step(-3.,wd);

  // Sea: shallows, three engraved water lines, a broad quiet glint.
  float w=-wd,wl=0.;vec3 sc=mix(shallow,sea,smoothstep(0.,2.6,w));
  float lw=max(.045,pd*.6);
  wl=(1.-smoothstep(lw*.4,lw,abs(w-.62)))*.5+(1.-smoothstep(lw*.4,lw,abs(w-1.25)))*.3+(1.-smoothstep(lw*.4,lw,abs(w-1.95)))*.17;
  sc=mix(sc,dark>.5?shallow*2.2:sea*.78,wl*clamp(.12/pd-.35,0.,1.)*.8);
  float sp=pow(max(dot(n,normalize(L-d)),0.),26.);

  // Land: whose it is. Below 32768 a field of this course, from 32768 another country, 0 the rest of its own.
  int ci=int(mod(id.r*255.+id.g*65280.,65536.)+.5);
  if(id.a<.5&&ci<32768)ci=0;
  vec3 base=plain*(.86+.26*id.b);
  float on=0.,front=0.,fresh=0.,we=distance(n,E),past=smoothstep(.02,-.3,we-wave);
  vec3 wc=dark>.5?sc:mix(sc,sc*vec3(.74,.86,.96),smoothstep(0.,.6,sink));
  float bl=a.b*RA,bc=a.a*RA;
  if(ci>0&&ci<32768)base=mix(base,land*(dark>.5?.62:OWN_LIGHT),dark>.5?.36:OWN_TINT);
  else{
    base*=dark>.5?vec3(1.3):OTHER_LAND;
    if(ci>32767){
      vec3 cc=texelFetch(D,ivec2(ci-32768,2),0).rgb,w3=vec3(.2126,.7152,.0722);
      cc*=dot(base,w3)/max(dot(cc,w3),.01);
      base=mix(base,cc,dark>.5?.03:0.);
      ci=0;
    }
    base=mix(base,wc,rest*sink*.5);
  }
  if(ci>0){
    vec4 c=texelFetch(D,ivec2(ci-1,0),0),c2=texelFetch(D,ivec2(ci-1,1),0);
    // \`filledAt\` in fill.ts: where this place lies along the line, and whether the line has come so far.
    on=c2.z<.5&&fill>=c.y?1.:0.;
    if(c2.z<.5&&fill>c.x&&fill<c.y){
      float all8=0.,way=0.,near=9.;
      for(int i=0;i<POINTS;i++){
        vec3 e=n-texelFetch(D,ivec2(ci-1,3+i),0).xyz;float d2=dot(e,e),w=c2.w/(d2+c2.w);w*=w*w;
        all8+=w;way+=w*float(i);near=min(near,d2);
      }
      float late=clamp((way/all8/float(POINTS-1)+sqrt(near)*c2.x-c.z)/c.w,0.,1.);
      float u=clamp(((fill-c.x)/(c.y-c.x)*(1.+FRONT)-late)/FRONT,0.,1.);
      on=u*u*(3.-2.*u);
    }
    if(c2.z<.5)on=max(on,done);
    front=on*(1.-on)*4.*(1.-done);
    fresh=on*exp(-max(fill-c.y,0.)*3.5)*(1.-done);
    vec3 tint=mix(land*(dark>.5?.6:.8),mix(land,hi,dark>.5?.55:.4),c2.y);
    base=mix(base,tint*(.88+.3*g.a)*mix(dark>.5?.8:.94,dark>.5?1.08:1.,past),on);
    // A skipped topic keeps its place and stays dim.
    if(c2.z>.5)base=mix(base,land*(dark>.5?.3:1.25),rest*(dark>.5?.75:.42));
  }
  float mine=ci>0&&dark<.5?1.-on:0.;

  // Fields sit in thin cells, like enamel on a seal, with a wider cut between countries.
  float own=step(.5,id.a),cw=.058+pd*.22;
  float k=1.-smoothstep(cw-pd*.5,cw+pd*.6,bl),kc=1.-smoothstep(cw*1.5-pd*.5,cw*1.5+pd*.6,bc);
  vec3 cut=dark>.5?land*.13:plain*.97,cell=mix(mix(base*(dark>.5?.55:.8),cut,own),cut,step(k*.5,kc));
  float groove=max(k*mix(.3*clamp(.3/pd-.25,0.,1.),.9,own),kc*.92)*clamp(.34/pd,.3,1.);
  base=mix(base,cell,groove);

  vec3 co=mix(sc,base,ln);
  float li=mix(max(flatL,0.),max(dl,0.),mix(.25,1.,ln))*mix(dark>.5?.4:.8,1.,term)*1.05;
  float fl=(dark>.5?.5:.6)+(dl-flatL)*.6;
  li=mix(li,.5*(li+fl+sqrt((li-fl)*(li-fl)+.012)),max(on,mine*.8)*ln);
  vec3 c3=co*(key*li+fil*(.8+.2*dot(n,Y)));
  c3*=1.-shade*(dark>.5?.55:.26);
  c3+=(1.-ln)*sp*key*(dark>.5?.022:.10)*mix(vec3(1.),air,.4);
  // Lit land keeps a light of its own, brightest where the light runs out from the line.
  c3+=on*ln*land*(dark>.5?mix(.07,.2,past):.03+.12*(1.-term))*(1.-groove);
  c3+=ln*(1.-groove)*mix(land,hi,.6)*(front*.3+fresh*.2)*(dark>.5?1.:.5);
  // The head of the line is a lamp over the land.
  float hx=distance(n,H);c3+=co*mix(vec3(1.),hi,.35)*headOn*(exp(-hx*hx*340.)*(dark>.5?.9:.16));
  // The last topic sends one slow wave of light back through everything lit, and it stays in the shallows.
  float ow=texture(O,n).r;ow*=ow*(1.-ln);c3+=(dark>.5?land*.2:(land-sea)*.16)*ow*past;
  float wx=we-wave;c3+=hi*wf*exp(-wx*wx*(wx>0.?1400.:160.))*on*ln*(1.-.9*groove)*(dark>.5?.42:.36);
  float fr=pow(1.-ndv,3.2);
  c3=mix(c3,air*(dark>.5?.85:1.05)*(.25+.75*term),fr*(dark>.5?.5:.2)*smoothstep(-.3,.5,flatL)*(1.-.6*on*ln));
  if(dark<.5)c3*=1.-.3*smoothstep(.93,1.,m);

  vec3 col=mix(back,c3,edge);float al=max(cover,edge)*all;
  float mx=max(col.r,max(col.g,col.b));if(mx>1.)col=mix(col/mx,vec3(1.),min(.45,(mx-1.)*.3));
  col=pow(max(col,0.),vec3(1./2.2));
  col+=(fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453)-.5)/255.;
  o=vec4(col*al,al);
}`;

/** The line lies on the land; `flatv` draws its shadow. l: a quiet crossing. j: a jump that fades once the walk is over. */
export const ROUTE_V = `${HEAD}${CAMERA}
#define JUMP_THIN .7
in vec4 a;in vec4 t;in float l,j;
uniform float wide,mn,head,flatv,rest,thin;uniform vec3 L;
out vec2 v;out vec3 W;out float quiet,jump;
void main(){
  float age=max(head-a.w,0.);vec3 n=a.xyz,p=n*1.0012;
  if(flatv>.5)p=normalize(n-(L-n*dot(n,L))*.003)*1.0012;
  vec3 side=normalize(cross(t.xyz,flatv>.5?n:normalize(C-p)));
  float ppu=f/max(dot(C-p,Z),.05),near=exp(-age*3.2);
  float w=max(min(wide,3.1/ppu)*(.66+.6*near),mn/ppu)*mix(1.,.6+.4*near,l)*mix(1.,thin,rest)*mix(1.,JUMP_THIN,j*rest);
  if(flatv>.5)w=w*1.5+.001;
  p+=side*t.w*w;W=p;v=vec2(t.w,a.w);jump=j*rest;quiet=l*smoothstep(.2,1.15,age);
  vec3 q=p-C;float z=-dot(q,Z);
  vec2 c=(shift+vec2(dot(q,X),-dot(q,Y))*f/z)/res*2.-1.;
  gl_Position=vec4(c.x*z,-c.y*z,(z-.02)/60.*z*2.-z,z);
}`;
export const ROUTE_F = `${FRAG}${CAMERA}
#define JUMP_FADE .2
in vec2 v;in vec3 W;in float quiet,jump;
uniform float head,flatv,all,dark,wave,wf,rest,old;uniform vec3 line,casing,E;
void main(){
  if(v.y>head)discard;
  vec3 d=normalize(W-C);float b=-dot(C,d),m=length(C+b*d);
  float hid=distance(W,C)>b-.002?smoothstep(1.002,.997,m):0.,x=abs(v.x);
  float dim=(1.-jump*JUMP_FADE)*(old>0.?mix(mix(.5,1.,exp(-max(head-v.y-.5,0.)*.8)),mix(.5,1.,smoothstep(0.,.95,v.y/old)),rest):1.);
  if(flatv>.5){
    o=vec4(vec3(0.),pow(1.-x,1.5)*(dark>.5?.55:.26)*(1.-hid)*all*smoothstep(0.,.03,head-v.y+.01)*(1.-quiet)*dim);
    return;
  }
  if(hid>.5)discard;
  float we=distance(normalize(W),E)-wave,past=smoothstep(.02,-.3,we);
  vec3 c=line*(.66+.34*sqrt(max(1.-x*x,0.)))*mix(mix(dark>.5?.8:1.,1.,past),1.1,exp(-max(head-v.y,0.)*3.));
  c=mix(c,casing,smoothstep(.62,.8,x)*(1.-.75*quiet));
  c+=(dark>.5?1.:0.)*line*wf*exp(-we*we*60.)*.5;
  float al=mix(1.,mix(dark>.5?.5:.55,.75,rest),quiet)*smoothstep(.02,mix(.26,.13,rest),dot(normalize(W),-d));
  o=vec4(pow(c,vec3(1./2.2)),1.)*all*al*dim;
}`;

/** The stops: a bead each, an open ring where the line began (k 1), a seal with a tick where it ended (k 2). */
export const STOP_V = `${HEAD}${CAMERA}
in vec4 a;in float k;uniform float now,done,sz,mid,rest;out vec2 v;out float r,kk,al;
void main(){
  float g=done>0.?1.:clamp((now-a.w)/(k>1.5?.42:.22),0.,1.);g=1.-pow(1.-g,3.);
  vec3 n=a.xyz,q=n*1.0012-C;float z=-dot(q,Z),fc=dot(normalize(-q),n);
  r=clamp(f/z*.0125,2.1,5.)*sz*(k>1.5?3.3:k>.5?2.7:mid)*g;
  float turn=k>.5?smoothstep(mix(.14,.04,rest),mix(.36,.2,rest),fc):1.;r*=turn;
  al=(k>.5?step(.04,turn):smoothstep(.03,.16,fc))*step(.02,g*(k>.5?1.:mid));
  v=(${CORNER})*(r+3.);kk=k;
  vec2 c=(shift+vec2(dot(q,X),-dot(q,Y))*f/z+v)/res*2.-1.;gl_Position=vec4(c.x,-c.y,0.,1.);
}`;
export const STOP_F = `${FRAG}in vec2 v;in float r,kk,al;uniform vec3 line,casing,land;uniform float all,px,sz;
float seg(vec2 p,vec2 a,vec2 b){return length(p-a-(b-a)*clamp(dot(p-a,b-a)/dot(b-a,b-a),0.,1.));}
void main(){
  float x=length(v),w=.7*px,e=1.1*clamp(sz,.4,1.),A=1.-smoothstep(r+e-w,r+e+w,x);
  vec3 c=mix(line,casing,smoothstep(r-w,r+w,x));
  if(kk>1.5){
    vec2 p=v/r,m=vec2(-.12,.33);
    float q=min(seg(p,vec2(-.43,.03),m),seg(p,m,vec2(.44,-.3)))*r,h=max(r*.115,.75);
    c=mix(c,casing,1.-smoothstep(h-w,h+w,q));
  }else if(kk>.5)c=mix(land,c,smoothstep(r*.58-w,r*.58+w,x));
  o=vec4(pow(c,vec3(1./2.2)),1.)*A*al*all;
}`;

/** Which way a long jump went: an arrowhead on the line, there once the walk is over. d: along the line. */
export const ARROW_V = `${HEAD}${CAMERA}
in vec3 a,d;uniform float sz,rest;out vec2 v;out float r,al;
vec2 at(vec3 n){vec3 q=n*1.0012-C;return vec2(dot(q,X),-dot(q,Y))*f/-dot(q,Z);}
void main(){
  vec3 q=a*1.0012-C;float z=-dot(q,Z),fc=dot(normalize(-q),a);
  r=clamp(f/z*.0155,3.,7.)*sz;al=rest*smoothstep(.1,.26,fc);
  vec2 e=normalize(at(a+d*.01)-at(a)),c=${CORNER};
  v=c*(r*1.2+7.);
  c=(shift+at(a)+e*v.x+vec2(-e.y,e.x)*v.y)/res*2.-1.;gl_Position=vec4(c.x,-c.y,0.,1.);
}`;
export const ARROW_F = `${FRAG}in vec2 v;in float r,al;uniform vec3 line,casing;uniform float all,px;
void main(){
  float w=.7*px,y=abs(v.y),x=max(dot(vec2(v.x-r*1.2,y),vec2(.3,.954)),dot(vec2(-v.x-r*.55,y),vec2(.819,-.573)));
  float A=1.-smoothstep(1.-w,1.+w,x);
  o=vec4(pow(mix(line,casing,smoothstep(-w,w,x)),vec3(1./2.2)),1.)*A*al*all;
}`;

/** The head of the line while it is under way. */
export const LAMP_V = `${HEAD}${CAMERA}uniform vec3 P;uniform float r;out vec2 v;
void main(){
  v=${CORNER};vec3 q=P-C;
  vec2 c=(shift+vec2(dot(q,X),-dot(q,Y))*f/-dot(q,Z)+v*r*vec2(1.,-1.))/res*2.-1.;gl_Position=vec4(c.x,-c.y,-.9,1.);
}`;
export const LAMP_F = `${FRAG}in vec2 v;uniform vec3 line,air,casing;uniform float all,r,px,dark;
void main(){
  float x=length(v)*r,core=r*.2,aa=.7*px,c=1.-smoothstep(core-aa,core+aa,x),ring=1.-smoothstep(core+1.6-aa,core+1.6+aa,x);
  float g=pow(max(1.-length(v),0.),2.6)*(dark>.5?.5:0.);
  vec4 q=vec4(pow(air,vec3(1./2.2))*g,g*.5);
  q=mix(q,vec4(pow(casing,vec3(1./2.2)),1.),ring);
  o=mix(q,vec4(pow(line,vec3(1./2.2)),1.),c)*all;
}`;
