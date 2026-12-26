/**
 * The water of the first entry (scene.ts), as the graphics card draws it.
 *
 * One shader over the whole page: how deep this point lies under the water's
 * edge (`s`, in page heights), then what is seen there: the sea from below,
 * foam near a moving edge, the app's mark and the words lying in it, and the
 * water that stays in a button. Every length is in page heights, y up, x from
 * the page's middle. What changes over time is worked out in scene.ts: an
 * expression made of uniforms alone costs seconds of compiling on Windows.
 */
export const FRAGMENT = `precision highp float;
// C: this canvas in the page (left, bottom, page height) in its own pixels. G: the button, centre and half size.
// H: its corner, how high its water stands over its rim, how much the water in it is squeezed. V: how broken a falling edge is
// B, E, O: the round body that wells up, its heart, how far it goes left, right, down, up; its size, its neck to the button, the film it leaves
// K: a body that closes on the button from every side: how square it is (0: the round one), its lean (sine, cosine), and how far its foam has drawn together with it.
// ...of the round one: how much of its edge is in short waves (and how little foam the side it leaves behind has), 1 and how far its waves have run down (under 1: up), and how much smaller all of them are
// J: the tongues that fall out of a round one: where the tip is, how thick it is there, and at its root (0: none), which lies at the button's height, part of the way across to the tip
// sk: the shade it throws on the page
// S: the waves in the button. D: how far what lies in the water is moved
uniform vec3 C,H,O;uniform vec4 G,E,Q,X,K,J[3];uniform vec2 B,D,S;uniform float V,deep,pu,gs,sd,sk,t,lg,lt,wd,sz,li,fa,ff,fw,wo,re,dn,up,dp,dw,px,cp;
uniform vec3 cDeep,cMid,cDark,cSky,cSun,cGlow,cMark,cBtn,uFade,uFadeW;uniform sampler2D W,L,M,T;
#define A(p) texture2D(W,p)
#define N(p) (texture2D(W,p).b-.5)
#define F(p) texture2D(L,p).r
float ss(float a,float b,float x){x=clamp((x-a)/(b-a),0.,1.);return x*x*(3.-2.*x);}
vec3 ray(vec2 p){float y=(p.y-.5)*1.3;return vec3(p.x*1.3*wd,y*.81+.58,.81-y*.58);}
// under water, looking up at the skin of the sea
vec3 sea(vec2 p,vec2 P,float k){
 vec3 r=ray(p),v=mix(cDeep,cMid,ss(-.15,1.05,1.12-k+.2*up)),c=v,o=ray(P);
 if(o.y>.04){vec2 w=o.xz*(.62-.2*up)/o.y;float far=length(vec2(r.x,o.z))*(.62-.2*up)/o.y;w+=vec2(0.,-dn)*.9;
  vec4 a=A(w*.42+t*vec2(.06,-.03)),b=A(w*mat2(.8,.7,-.7,.8)+t*vec2(.16,-.05)),e=A(w*2.7+t*vec2(.3,-.1));
  vec2 g=(a.rg-.5)*.25+(b.rg-.5)*.3+(e.rg-.5)*.4,m=r.xz*inversesqrt(dot(r,r))*1.2,u=vec2(m.x/wd+.05,m.y-.32)*(1.-.22*up)+g*.28;m+=g*1.2;
  float s=dot(u,u),web=ss(.05,.9,max(a.a,b.a*.8)*(.3+e.b)+e.a*.3);
  vec3 sky=mix(cGlow*.75,cSky,ss(.1,1.1,.5+g.y*1.7+g.x))*(.28+.14*lg)*(.7+.3*lt)+mix(cGlow,cSky,exp(-s*25.))*(.5+.5*lg)*(.5+.15*lt)*exp(-s*11.)+cSun*.2*exp(-s*40.)+cSky*(.3*exp(-s*3.)*(.5+lg)+web*(.35+.35*lg)*(.85+.15*lt));
  c=mix(v,mix(mix(cDark,cMid,clamp(.7+.6*g.x+.5*g.y,0.,1.))+cGlow*web*.5,sky,ss(1.5+.3*up,.45,dot(m,m))*ss(1.9,.6,far)),exp(-far*.45)*ss(.04,.35,o.y));}
 // light coming down in shafts
 P.y+=dn;float a=(p.x+.09)/(1.35-min(p.y,1.2)),q=A(P*vec2(2.3,4.5)+t*vec2(.2,-.1)+.3*N(P*.9+t*.1)).a,s;a*=1.-.2*up;
 a+=.22*N(P*vec2(.8,.5));s=ss(.34,.95,A(vec2(a*.6+t*.05+.09,t*.1+.18)).b*.55+A(vec2(a*1.7-t*.08-.13,t*.09+.55)).b*.45)*exp(-a*a*1.3)*(1.+.5*up);
 vec2 h=p-vec2(-.03,1.02);
 return c*(1.+.36*N(P*.7+t*vec2(.06,0.))+.5*N(P*vec2(1.6,2.6)+.4))+cGlow*(.2*exp(-dot(h,h)*20.)+.09*exp(-dot(h,h)*2.)+s*.45*ss(.1,.9,p.y)+q*q*(.18+.45*N(P*1.4-t*.05))*ss(-.6,.9,p.y))*(.5+.6*lg)*(.75-.25*lt);}
vec3 tone(vec3 c){c=mix(c,1.-.25*exp((.75-c)*4.),step(.75,c));return pow(max(c,0.),vec3(.4545));}
void main(){
 vec2 p=(gl_FragCoord.xy+C.xy)/C.z,q=p-G.xy;
 // where we look in the water: it is squeezed towards the button together with its body
 vec2 y=G.xy+D+q*H.z;
 // the button as a vessel, whose water can stand over the rim and rock
 float dr=K.x>0.?0.:K.z-1.,cr=min(H.x,G.z),X1=q.x/G.z,hs=(S.x*sin(X1*1.35)+S.y*cos(X1*2.7+.4))*ss(1.06,.72,abs(X1));
 vec2 q2=vec2(q.x,q.y-max(hs,0.)*step(0.,q.y)),b=abs(q2)-G.zw+cr,m=K.x>0.?mat2(K.z,-K.y,K.y,K.z)*(p-B):p-B,nb=m*inversesqrt(dot(m,m)+1e-5),wp=K.x>0.?y*1.2:p+q*(K.w-1.)+vec2(0.,dr),ax=mix(E.xz,E.yw,.5+.5*m*inversesqrt(m*m+.35*dot(m.yx,m.yx)+1e-5)),e=m/ax;
 float box=length(max(b,0.))+min(max(b.x,b.y),0.)-cr,l=length(e)+1e-4,am=.25*(E.x+E.y+E.z+E.w),gd=mix(1.,am*length(e/ax)/l,ss(.15,.75,l*am/max(O.x,.01))),
 wb=(K.x>0.?1.6:1.6-K.y)*N(wp*.55+t*vec2(.05,.09)+.3)+(K.x>0.?.35:.7+K.y)*N(wp*1.35-t*vec2(.11,.07)+dr*vec2(.5,1.3)),kv=H.y-box+V*wb,km;
 // a body between a square and a round one: its own distance, and which way its edge faces
 if(K.x>0.){vec2 a=abs(e)+1e-4,g;l=pow(pow(a.x,K.x)+pow(a.y,K.x),1./K.x);g=pow(a/l,vec2(K.x-1.))/ax;gd=mix(1.,am*length(g),ss(.15,.75,l));nb=normalize(sign(e)*g+1e-5);}
 // the mass of the water: a body that grows or shrinks
 // a wave this far out would lie on the page as a drop by itself, and at the wide ends of a flat body it would be drawn out
 if(J[0].w>0.)wb=mix(min(wb,.6),min(wb,-.1),ss(.02,.11,(l*am-O.x)/max(gd,.4)))*min(1.,max(gd,.4));
 km=(O.x-l*am+wo*wb)/max(gd,.4);
 float tip=0.;
 if(J[0].w>0.)for(int i=0;i<3;i++){vec2 r=vec2(mix(G.x,J[i].x,.6),G.y),d=J[i].xy-r,u=p-r;float a=clamp(dot(u,d)/max(dot(d,d),1e-5),0.,1.),j,h,v;
  u-=d*a;j=mix(J[i].w,J[i].z,a)-length(u)+wo*wb*.5;h=max(.16-abs(km-j),0.)/.16;v=ss(-.03,.03,j-km);
  km=max(km,j)+h*h*.04*ss(.008,.05,J[i].w);nb=mix(nb,u*inversesqrt(dot(u,u)+1e-5),v);tip=mix(tip,ss(.55,1.,a),v);}
 // the two hang together by a neck
 float hk=max(O.y-abs(kv-km),0.)/O.y,k=max(kv,km)+hk*hk*O.y*.25,z0=sqrt(H.z),fast=K.x>0.?1.:ss(.8,1.25,length(m)/(l*am)),inV=ss(-.06,.06,kv-km);
 vec2 qv=q2*vec2(G.w/G.z,1.),n=mix(nb,qv*inversesqrt(dot(qv,qv)+.15*G.w*G.w),inV);
 float s=k;vec4 o=vec4(0.);
 // poured: the lower edge foams along its whole width, also where the sides are faster than it
 if(J[0].w>0.)fast=max(fast,ss(.1,-.3,nb.y));
 // it stands on the page and throws a shade there
 float sh=sk*fa*exp(min(k,0.)*75.)*ss(-.05,0.,k);
 if(s>-.05-O.z){
  // foam: on the edge that moves, and for a moment on what it has left behind
  vec2 f=K.x>0.?m*K.w:p-normalize(m+1e-5)*O.x*.55,g;
  // ...and its foam runs down with it: around a flat body the round pattern would be drawn out into streaks
  if(J[0].w>0.)f=p+vec2(0.,E.z*.55);
  g=A(f*vec2(1.7,1.3)+t*vec2(.1,.2)).rg-.5;f+=g*.035;f*=mix(1.,z0,.6);
  float fi=ff*mix(.35,1.,max(fast,tip))*(K.x>0.?1.:max(.85*tip,1.-K.y*(ss(-.3,.9,dr<0.?-nb.y:nb.y)+(dr<0.?.8:.5)*ss(.02,-.2,N(p*2.3+vec2(0.,dr+1.))))));
  float fo=F(f*vec2(1.9,2.1)-t*.05),fb=F(f*vec2(5.1,5.4)+vec2(.4+t*.12,t*.16)),lace=max(fo*(.72+.4*fb),fb*.9),b0=ss(-.22,.25,N(p*1.1-t*.1)),pa=ss(-.18,.2,N(p*1.5+vec2(-t*.1,.6+t*.2)));
  s+=fi*fw*(N(f*2.6+t*vec2(-.1,.4))*.5+.45*abs(N(f*3.4+t*.3+.3))+(fb-.5)*.1)/z0;
  float S=max(s,0.)*z0,z=S/fw/(.4+.9*b0*b0),w=(S+li)/(.95+N(vec2(y.x*1.3+.3,s*.4-t*.2)))+g.x*.08*fa*exp(-S*9.),
  st=.55+N(y*1.7+vec2(s*2.,-t*.3))*1.1+N(y*4.-t*.4+g*.2)*.7+(A(y*vec2(2.6,1.7)+g*.3).g-.5)*.6;
  // how the skin leans at the rim: it is a rounded body, lit from above
  float rim=exp(-max(k,0.)*z0/(.022+.02*b0)),lean=dot(n,vec2(-.25,.97));
  vec3 c=sea(y,y+g*.1*exp(-S*7.)-n*rim*.12*fa,k*.55+deep);
  c=mix(c,cDark,(.55-.3*lean)*mix(.3,1.,sd)*ss(.42,.2,w)*ss(-.02,.16,w));
  c=mix(c,mix(cMid*.75,cGlow*.95,clamp(1.2*st-.3+.45*lean,0.,1.))+(c-cMid)*.35+cSky*A(y*vec2(3.,2.2)+g*.6).a*.35*st,ss(.22,.07,w)*fa);
  float a=(.55+.7*pa)*exp(-z*z*.9)*fi,fm=a+.5*fi*ss(5.,.7,S/fw/(.4+.9*b0*b0))*b0,m0=(lace*.95+fm*.62)*ss(0.,.3,fi),fk=ss(.84,1.08,m0-.7*ss(1.25,3.,z));
  c=mix(c,cDark*.8,.5*ss(.1,.8,fm));
  // the mark (M) and the words (T) lie in the water, deep or near, and go where it goes
  vec2 u=y-vec2(Q.x,.5+Q.y),v=(y-X.xy+(A(y*2.1+t*.13).rg-.5)*(.0035+.018*dw))/X.zw;u=mat2(Q.w,-Q.z,Q.z,Q.w)*u/sz;
  float ub=max(abs(u.x),abs(u.y)),vb=max(abs(v.x),abs(v.y));
  c=mix(c,mix(cDark*(1.-.3*lt),c,.25-.21*lt),(.62+.35*lt)*(1.-dw)*exp(-dot(v*vec2(.62,.55),v*vec2(.62,.55))*1.6)*step(.001,X.z));
  vec4 m=texture2D(M,u*.5+.5,dp*dp*4.4-.6)*step(ub,1.);
  c=mix(c,mix(cMid*.6,c,.2),ss(1.2,.3,length(u))*.8*(1.-dp)*ss(.8,.6,fm))*(1.-.25*m.b*(1.-dp));
  c=mix(c,mix(c,mix(cSky,cMark*1.05,.35+.65*ss(-.9,.7,u.y))+cSun*A(y*1.1+t*.05).a*.3,uFade),m.r*ss(1.,.8,dp)*ss(.8,.6,fm));
  c=mix(c,mix(c,cMark*1.05,uFadeW),texture2D(T,v*.5+.5,dw*4.-.5).r*step(vb,1.)*ss(1.,.7,dw));
  float hi=dot(A(f*2.3+.1).rg-.5,vec2(-p.x*2.,1.))+(A(f*7.).r-.5)*.8+(F(f*vec2(5.1,5.4)+vec2(.4+t*.12,t*.16+.05))-fb)*.35;
  c=mix(c,mix(mix(mix(c,cGlow*.75,.6),cSky*(.8+.5*N(f*1.3)),lt*.8),cSun,clamp(.14+.5*lace+.6*exp(-z*z*1.5)-.25*ss(.5,1.6,z)+hi*1.3+.25*lean,0.,1.)*(1.-lt*.4*exp(-S*60.))),fk);
  // a round, lit edge
  c+=cSky*rim*(1.-fk)*(.5*max(lean,0.)*max(lean,0.))*fa-c*rim*.45*max(-lean,0.)*fa*(1.-fk);
  // at home in the button: the button's own colour, lit by its water, never so bright that the label suffers
  float rh=re*ss(.03,.004,box);
  if(rh+pu>0.){vec2 g1=q/G.w*gs,o1=A(g1*.05+t*vec2(.008,.012)).rg-.5;g1+=o1*1.5;
   // light on the floor of a shallow bowl, seen from above: two nets that slide over each other, bright where they meet
   float n1=A(g1*.115+t*vec2(.014,.009)).a,n2=A(g1*mat2(.77,.64,-.64,.77)*.09-t*vec2(.011,.015)+.37).a,calm=1.-.6*ss(1.5,.35,length(vec2(q.x/G.w*.42,q.y/G.w))),web=(ss(0.,.8,n1*.6+n2*.6)*.7+ss(.05,.9,sqrt(n1*n2))*.6)*calm,
   sw=N(g1*.09+t*vec2(.03,-.012))+.6*N(g1*.16-t*vec2(.04,.02)+.6),top=(G.w+hs-q.y)/cp-3.6-1.1*sin(q.x/G.w*1.2+t*1.3)-.7*sin(q.x/G.w*2.3-t*1.8+1.);
   vec3 h=cBtn*(.8+.55*sw)+mix(cBtn,cGlow,.35)*web*.5;
   // on its way in, the sea turns into the water of the button
   c=mix(c,mix(cBtn*(.55+1.5*dot(c,vec3(.33))),h*min(1.,.19/dot(h,vec3(.2126,.7152,.0722))),.8*pu*pu),pu*(1.-fk));
   float ed=exp(-top*top*.45)*rh*rh*ss(-1.,1.,(G.w+max(hs,0.)-q.y)/cp-.5);h=mix(h,cBtn*mix(1.12,.62,ss(3.,9.,(G.w-q.y)/cp)),ss(.7,-.7,top));
   float hy=dot(h,vec3(.2126,.7152,.0722));h*=min(1.,.17/hy);h=mix(h,cSky,ed*.3);
   c=mix(c,h,rh*(1.-fk*(1.-rh)));}
  float al=ss(-.6*px,.6*px,s);
  o=vec4(tone(c)*al,al);
  // the wet page behind it
  if(O.z>.004){float qq=clamp(-s/(O.z*(.35+1.1*pa)),0.,1.),wet=ss(.0,.2,lace*.75+(A(f*vec2(3.6,2.7)+.3).g-.5)*.7-.42-.75*qq)*(1.-qq*qq)*step(.01,1.-qq);
   vec3 wc=mix(mix(cGlow*.75,cSky*.8,lt),cSun,clamp(lace*1.4-.3-.4*qq,0.,1.)*(1.-.3*lt));wet*=.85*(1.-al);o+=vec4(tone(wc)*wet,wet);}
 }
 o.a+=sh*(1.-o.a);
 gl_FragColor=o+(fract(52.98*fract(dot(gl_FragCoord.xy,vec2(.06711,.00584))))-.5)*.006*vec4(o.aaa,0.);}`;
