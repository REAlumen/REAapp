// Efectos y generadores. Cada entrada define sus parámetros y una función GLSL.
// Los valores llegan en el array uniforme p[]; `time` en segundos y `beat` en pulsos.

const param = (name, min, max, def) => ({ name, min, max, def });

export const EFFECTS = {
  'Add Subtract': { params: [param('Cantidad', -1, 1, 0.2)], glsl: 'vec4 fx(vec2 v){vec4 c=texture(tex,v);c.rgb=clamp(c.rgb+p[0],0.,1.);return c;}' },
  Blow: { params: [param('Ganancia', 1, 8, 3), param('Umbral', 0, 1, 0.5)], glsl: 'vec4 fx(vec2 v){vec4 c=texture(tex,v);c.rgb+=max(c.rgb-p[1],0.)*p[0];return c;}' },
  Colorize: { params: [param('Tono', 0, 1, 0), param('Saturación', 0, 1, 1)], glsl: 'vec3 h(float t){return clamp(abs(mod(t*6.+vec3(0,4,2),6.)-3.)-1.,0.,1.);} vec4 fx(vec2 v){vec4 c=texture(tex,v);float l=dot(c.rgb,vec3(.299,.587,.114));c.rgb=mix(vec3(l),h(p[0])*l,p[1]);return c;}' },
  Flip: { params: [param('Horizontal', 0, 1, 1), param('Vertical', 0, 1, 0)], glsl: 'vec4 fx(vec2 v){if(p[0]>.5)v.x=1.-v.x;if(p[1]>.5)v.y=1.-v.y;return texture(tex,v);}' },
  'Invert RGB': { params: [param('Mezcla', 0, 1, 1)], glsl: 'vec4 fx(vec2 v){vec4 c=texture(tex,v);c.rgb=mix(c.rgb,1.-c.rgb,p[0]);return c;}' },
  Kaleidoscope: { params: [param('Segmentos', 2, 16, 6), param('Rotación', 0, 6.283, 0)], glsl: 'vec4 fx(vec2 v){vec2 q=v-.5;q.x*=res.x/res.y;float a=atan(q.y,q.x)+p[1],s=6.28318/floor(p[0]);a=mod(a,s);a=abs(a-s/2.);q=length(q)*vec2(cos(a),sin(a));q.x*=res.y/res.x;return texture(tex,q+.5);}' },
  LoRez: { params: [param('Bloques', 4, 300, 60)], glsl: 'vec4 fx(vec2 v){vec2 n=vec2(p[0],p[0]*res.y/res.x);return texture(tex,(floor(v*n)+.5)/n);}' },
  Mirror: { params: [param('Horizontal', 0, 1, 1), param('Vertical', 0, 1, 0)], glsl: 'vec4 fx(vec2 v){if(p[0]>.5&&v.x>.5)v.x=1.-v.x;if(p[1]>.5&&v.y>.5)v.y=1.-v.y;return texture(tex,v);}' },
  RadialBlur: { params: [param('Fuerza', 0, 0.5, 0.1)], glsl: 'vec4 fx(vec2 v){vec4 c=vec4(0);for(int i=0;i<16;i++){c+=texture(tex,.5+(v-.5)*(1.-p[0]*float(i)/15.));}return c/16.;}' },
  Ripples: { params: [param('Amplitud', 0, 0.1, 0.02), param('Frecuencia', 1, 80, 30), param('Velocidad', 0, 10, 3)], glsl: 'vec4 fx(vec2 v){vec2 q=v-.5;float d=length(q);return texture(tex,v+normalize(q+1e-5)*sin(d*p[1]-time*p[2])*p[0]);}' },
  'Shift Glitch': { params: [param('Cantidad', 0, 0.3, 0.05), param('Bandas', 2, 60, 20)], glsl: 'float r(float n){return fract(sin(n*91.3)*43758.5);} vec4 fx(vec2 v){float b=floor(v.y*p[1]);float t=floor(time*12.);v.x+=(r(b+t)-.5)*p[0]*step(.6,r(b*2.+t));return texture(tex,fract(v));}' },
  'Shift RGB': { params: [param('Distancia', 0, 0.1, 0.01), param('Ángulo', 0, 6.283, 0)], glsl: 'vec4 fx(vec2 v){vec2 d=p[0]*vec2(cos(p[1]),sin(p[1]));vec4 c=texture(tex,v);c.r=texture(tex,v+d).r;c.b=texture(tex,v-d).b;return c;}' },
  Slide: { params: [param('X', -1, 1, 0.25), param('Y', -1, 1, 0)], glsl: 'vec4 fx(vec2 v){return texture(tex,fract(v-p.xy));}'.replace('p.xy', 'vec2(p[0],p[1])') },
  Static: { params: [param('Cantidad', 0, 1, 0.3)], glsl: 'float r(vec2 n){return fract(sin(dot(n,vec2(12.98,78.23)))*43758.5);} vec4 fx(vec2 v){vec4 c=texture(tex,v);c.rgb=mix(c.rgb,vec3(r(v+fract(time))),p[0]);return c;}' },
  Tile: { params: [param('Columnas', 1, 16, 3), param('Filas', 1, 16, 3)], glsl: 'vec4 fx(vec2 v){return texture(tex,fract(v*vec2(floor(p[0]),floor(p[1]))));}' },
  Vignette: { params: [param('Tamaño', 0, 1.5, 0.6), param('Suavidad', 0.01, 1, 0.4)], glsl: 'vec4 fx(vec2 v){vec4 c=texture(tex,v);c.rgb*=1.-smoothstep(p[0],p[0]+p[1],length((v-.5)*2.));return c;}' },
  'Wave Warp': { params: [param('Amplitud', 0, 0.2, 0.03), param('Frecuencia', 1, 40, 8), param('Velocidad', 0, 10, 2)], glsl: 'vec4 fx(vec2 v){v.x+=sin(v.y*p[1]+time*p[2])*p[0];v.y+=cos(v.x*p[1]+time*p[2])*p[0];return texture(tex,v);}' },
};

const rgb = [param('Rojo', 0, 1, 1), param('Verde', 0, 1, 1), param('Azul', 0, 1, 1)];

export const GENERATORS = {
  'Color Sólido': { params: rgb, glsl: 'vec4 fx(vec2 v){return vec4(p[0],p[1],p[2],1);}' },
  Checkered: { params: [...rgb, param('Celdas', 2, 64, 16), param('Velocidad', 0, 4, 0.5)], glsl: 'vec4 fx(vec2 v){vec2 n=vec2(p[3]*res.x/res.y,p[3]);vec2 g=floor(v*n+vec2(beat*p[4],0.));float m=mod(g.x+g.y,2.);return vec4(vec3(p[0],p[1],p[2])*m,1);}' },
  Gradient: { params: [...rgb, param('Ángulo', 0, 6.283, 0), param('Velocidad', 0, 2, 0.25)], glsl: 'vec4 fx(vec2 v){float t=fract(dot(v-.5,vec2(cos(p[3]),sin(p[3])))+.5+beat*p[4]);t=abs(t*2.-1.);return vec4(vec3(p[0],p[1],p[2])*t,1);}' },
  Lines: { params: [...rgb, param('Cantidad', 1, 64, 12), param('Grosor', 0.01, 1, 0.3), param('Velocidad', -4, 4, 0.5)], glsl: 'vec4 fx(vec2 v){float f=fract(v.x*p[3]+beat*p[5]);return vec4(vec3(p[0],p[1],p[2])*step(f,p[4]),1);}' },
  Metaballs: { params: [...rgb, param('Bolas', 2, 12, 6), param('Velocidad', 0, 2, 0.4)], glsl: 'vec4 fx(vec2 v){vec2 q=(v-.5)*vec2(res.x/res.y,1.);float s=0.;for(int i=0;i<int(p[3]);i++){float f=float(i)+1.;vec2 c=.45*vec2(sin(time*p[4]*f*.7+f),cos(time*p[4]*f*.5+f*2.));s+=.012/max(dot(q-c,q-c),1e-4);}return vec4(vec3(p[0],p[1],p[2])*smoothstep(.8,1.2,s),1);}' },
  Rings: { params: [...rgb, param('Anillos', 1, 40, 8), param('Velocidad', -4, 4, 0.5)], glsl: 'vec4 fx(vec2 v){vec2 q=(v-.5)*vec2(res.x/res.y,1.);float f=fract(length(q)*p[3]-beat*p[4]);return vec4(vec3(p[0],p[1],p[2])*step(.5,f),1);}' },
  'Sine Wave': { params: [...rgb, param('Frecuencia', 1, 40, 6), param('Amplitud', 0, 0.5, 0.25), param('Grosor', 0.002, 0.1, 0.01)], glsl: 'vec4 fx(vec2 v){float y=.5+sin(v.x*p[3]*6.283+time*2.)*p[4];return vec4(vec3(p[0],p[1],p[2])*smoothstep(p[5],0.,abs(v.y-y)),1);}' },
  Spiral: { params: [...rgb, param('Brazos', 1, 12, 3), param('Velocidad', -4, 4, 0.5)], glsl: 'vec4 fx(vec2 v){vec2 q=(v-.5)*vec2(res.x/res.y,1.);float a=atan(q.y,q.x)*p[3]/6.283+length(q)*6.-beat*p[4];return vec4(vec3(p[0],p[1],p[2])*step(.5,fract(a)),1);}' },
  Stroboscope: { params: [...rgb, param('Por pulso', 0.25, 8, 2), param('Duración', 0.05, 0.95, 0.3)], glsl: 'vec4 fx(vec2 v){return vec4(vec3(p[0],p[1],p[2])*step(fract(beat*p[3]),p[4]),1);}' },
  Tunnelines: { params: [...rgb, param('Líneas', 2, 48, 16), param('Velocidad', -4, 4, 1)], glsl: 'vec4 fx(vec2 v){vec2 q=(v-.5)*vec2(res.x/res.y,1.);float d=max(abs(q.x),abs(q.y));float f=fract(1./max(d,.01)*.25+beat*p[4]*.25);float a=step(.5,fract(atan(q.y,q.x)/6.283*p[3]));return vec4(vec3(p[0],p[1],p[2])*step(f,.5)*(.3+.7*a)*smoothstep(0.,.2,d),1);}' },
};

export const TEXT_PARAMS = { size: 160, r: 1, g: 1, b: 1 };

// Modos 0-17: fórmulas por píxel. 18-33: también por píxel, medidos a opacidad 0.5 contra la app de referencia
// (parity/oracle). 34 en adelante: transiciones en las que la opacidad es el avance (0 = base, 1 = capa superior).
// Las constantes geométricas salen de las capturas a 0.5; lo que pasa a otras opacidades es interpolación propia.
export const TRANSITION_START = 34;

export const BLEND_GLSL = `
float hash(vec2 n){return fract(sin(dot(n,vec2(12.9898,78.233)))*43758.5453);}
float vnoise(vec2 q){vec2 i=floor(q),f=fract(q);f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);}
float luma(vec3 c){return dot(c,vec3(.299,.587,.114));}
vec4 at(sampler2D s, vec2 q){return (q.x<0.||q.y<0.||q.x>1.||q.y>1.)?vec4(0):texture(s,q);}
vec3 blendBase(int m, vec3 a, vec3 b){
  if(m==1) return min(a+b,vec3(1));
  if(m==2) return a*b;
  if(m==3) return 1.-(1.-a)*(1.-b);
  if(m==4) return mix(2.*a*b,1.-2.*(1.-a)*(1.-b),step(.5,a));
  if(m==5) return abs(a-b);
  if(m==6) return max(a-b,vec3(0));
  if(m==7) return max(a,b);
  if(m==8) return min(a,b);
  if(m==9) return a+b-2.*a*b;
  if(m==10) return mix(2.*a*b,1.-2.*(1.-a)*(1.-b),step(.5,b));
  if(m==11) return mix(a*(b+.5),1.-(1.-a)*(1.5-b),step(.5,b));
  float l=dot(b,vec3(.299,.587,.114));
  if(m==12) return mix(a,b,step(.5,l));
  if(m==13) return mix(b,a,step(.5,l));
  if(m==14) return mix(a,b,l);
  if(m==15) return 1.-abs(a-b);
  if(m==16) return min(a/max(1.-b,vec3(1e-4)),vec3(1));
  if(m==17) return max(1.-(1.-a)/max(b,vec3(1e-4)),vec3(0));
  return b;
}
// 50 Distance: sin fórmula cerrada identificada. Tabla 17x17 de f(base, capa superior) medida en gris contra la app
// de referencia (parity/oracle/blend-lut.json, NDI invertido) e interpolada; se aplica por canal, sin verificar en color.
const float DIST[289]=float[289](.00,.00,.00,.00,.00,.00,.00,.00,.00,.00,.00,.00,.00,.00,.00,.00,.00,.05,.06,.07,.08,.10,.10,.13,.15,.16,.18,.21,.24,.27,.30,.33,.38,.40,.12,.12,.13,.14,.16,.17,.20,.23,.25,.28,.32,.35,.39,.45,.48,.52,.57,.19,.17,.17,.19,.20,.23,.26,.29,.31,.35,.39,.44,.48,.53,.58,.63,.68,.25,.22,.22,.23,.25,.27,.30,.34,.38,.41,.45,.50,.55,.61,.66,.71,.77,.31,.27,.25,.26,.29,.31,.35,.37,.41,.45,.50,.56,.62,.67,.72,.78,.86,.36,.29,.28,.30,.32,.35,.37,.41,.45,.49,.55,.60,.65,.72,.77,.85,.94,.42,.34,.34,.34,.36,.37,.40,.44,.48,.52,.57,.63,.70,.76,.82,.89,1.00,.49,.39,.37,.36,.38,.39,.42,.46,.50,.55,.60,.66,.71,.78,.84,.92,1.00,.55,.43,.41,.39,.40,.42,.44,.48,.52,.56,.62,.67,.73,.81,.88,.94,1.00,.62,.47,.41,.42,.42,.42,.45,.49,.52,.56,.63,.68,.74,.81,.88,.94,1.00,.68,.50,.45,.42,.43,.44,.46,.49,.54,.57,.63,.69,.75,.81,.88,.94,1.00,.74,.55,.48,.45,.44,.45,.47,.49,.54,.57,.63,.69,.75,.81,.88,.94,1.00,.80,.57,.50,.47,.46,.45,.47,.49,.54,.56,.63,.69,.75,.81,.88,.94,1.00,.87,.61,.53,.48,.46,.45,.47,.49,.52,.56,.63,.69,.75,.81,.88,.94,1.00,.93,.63,.54,.49,.46,.45,.46,.49,.52,.56,.63,.69,.75,.81,.88,.94,1.00,.98,.67,.56,.50,.47,.45,.45,.47,.50,.56,.63,.69,.75,.81,.88,.94,1.00);
float distF(float a, float b){
  vec2 q=clamp(vec2(a,b),0.,1.)*16.; vec2 i=min(floor(q),vec2(15.)); vec2 f=q-i; int k=int(i.y)*17+int(i.x);
  return mix(mix(DIST[k],DIST[k+1],f.x),mix(DIST[k+17],DIST[k+18],f.x),f.y);
}
// Los modos "50 ..." quedan a medio camino entre la base y el modo completo.
vec3 blendFn(int m, vec3 a, vec3 b){
  if(m<18) return blendBase(m,a,b);
  if(m==18) return (a+blendBase(1,a,b))*.5;
  if(m==19) return (a+blendBase(7,a,b))*.5;
  if(m==20) return (a+blendBase(6,a,b))*.5;
  if(m==21) return (a+blendBase(17,a,b))*.5;
  if(m==22) return (a+blendBase(5,a,b))*.5;
  if(m==23) return (a+vec3(distF(a.r,b.r),distF(a.g,b.g),distF(a.b,b.b)))*.5; // 50 Distance
  if(m==24) return (a+blendBase(16,a,b))*.5;
  if(m==25) return (a+blendBase(2,a,b))*.5;
  if(m==26) return (a+blendBase(4,a,b))*.5;
  if(m==27) return a; // 50 Mask: el color es la base; la capa superior se usa como máscara de alfa.
  if(m==28) return .5+(a-b)*.5; // Displace
  if(m==29) return min(a+b*vec3(1,.26,0),vec3(1)); // RGB
  if(m==30){ // Shift RGB: canal rojo y verde intercambiados por mitades; azul desplazado medio cuadro arriba.
    bool left=uv.x<.5, top=uv.y<.5;
    return vec3(left?b.r:a.r, left?a.g:b.g, top?texture(over,vec2(uv.x,uv.y+.5)).b:a.b);
  }
  if(m==31) return texture(tex,vec2(fract(uv.x*101.),uv.y)).rgb*b; // Meta Mix
  if(m==32) return vec3(step(.5,hash(uv*res+fract(time)*61.))); // Static
  if(m==33) return min(hash(uv*res+fract(time)*37.)*(a+b),vec3(1)); // Noisy
  return b;
}
// Plano girado alrededor de un eje que pasa por su centro, en perspectiva. Devuelve coordenadas de textura o -1.
vec2 tilt(vec2 s, float ang, bool aroundX, float D){
  vec2 p=aroundX?s:s.yx;
  float c=cos(ang), sn=sin(ang), den=D*c+p.y*sn;
  if(den<=0.) return vec2(-1);
  float Y=p.y*D/den, X=p.x*(D-Y*sn)/D;
  vec2 r=aroundX?vec2(X,Y):vec2(Y,X);
  return vec2(r.x*.5+.5,.5-r.y*.5);
}
vec4 rect(sampler2D s, vec2 v, vec2 c, vec2 h){return at(s,(v-c)/(2.*h)+.5);}
// Cuadrilátero entre xr.x y xr.y con bordes superior e inferior lineales; ur y vr son el tramo de textura que muestra.
vec4 quad(sampler2D s, vec2 v, vec2 xr, vec2 tp, vec2 bt, vec2 ur, vec2 vr){
  if(v.x<xr.x||v.x>xr.y||xr.y<=xr.x) return vec4(0);
  float k=(v.x-xr.x)/(xr.y-xr.x), top=mix(tp.x,tp.y,k), bot=mix(bt.x,bt.y,k);
  if(v.y<top||v.y>bot) return vec4(0);
  return texture(s,vec2(mix(ur.x,ur.y,k),mix(vr.x,vr.y,(v.y-top)/(bot-top))));
}
vec4 over4(vec4 base, vec4 top){return vec4(mix(base.rgb,top.rgb,top.a),max(base.a,top.a));}
vec4 transition(int m, vec2 v, float t){
  vec4 a=texture(tex,v), b=texture(over,v);
  float tri=1.-abs(2.*t-1.);
  vec2 S=vec2(2.*v.x-1.,1.-2.*v.y);
  if(m==34){vec4 r=mix(a,over4(a,b),t); return vec4(vec3(luma(r.rgb)),r.a);} // B&W
  if(m==35) return t<=.5?a:b; // Cut
  if(m==36) return vnoise(v*vec2(res.x/res.y,1.)*14.)<t*1.8?b:a; // Dissolve
  if(m>=37&&m<=39){ // to Black, to White, to Color: se suma el color, con el máximo a mitad de recorrido.
    vec3 c=m==37?vec3(-1):m==38?vec3(1):vec3(1,.42,.176);
    vec4 r=mix(a,b,t); return vec4(clamp(r.rgb+c*tri,0.,1.),r.a);
  }
  if(m==40){ // LoRez: se pixela hacia negro y vuelve con la capa superior.
    float k=t<=.5?2.*t:2.-2.*t; vec2 n=res/mix(1.,64.,k);
    vec2 q=(floor(v*n)+.5)/n; vec4 r=t<=.5?texture(tex,q):texture(over,q);
    return vec4(r.rgb*(1.-k),r.a);
  }
  if(m==41) return v.y<t?at(over,vec2(v.x,v.y-t+1.)):at(tex,vec2(v.x,v.y-t)); // Push Down
  if(m==42) return v.x>1.-t?at(over,vec2(v.x-1.+t,v.y)):at(tex,vec2(v.x+t,v.y)); // Push Left
  if(m==43) return v.x<t?at(over,vec2(v.x-t+1.,v.y)):at(tex,vec2(v.x-t,v.y)); // Push Right
  if(m==44) return v.y>1.-t?at(over,vec2(v.x,v.y-1.+t)):at(tex,vec2(v.x,v.y+t)); // Push Up
  if(m==45) return length(v-.5)<.75*t?b:a; // Wipe Ellipse
  if(m==46){ // Zoom In: acerca la base hasta 25x y la capa superior llega desde 25x.
    return t<=.5?texture(tex,.5+(v-.5)/pow(25.,2.*t)):texture(over,.5+(v-.5)/pow(25.,2.-2.*t));
  }
  if(m==47){ // Zoom Out: la base se reduce a nada y la capa superior crece.
    float s=t<.5?1.-2.*t:2.*t-1.; if(s<=0.) return vec4(0);
    return t<.5?at(tex,.5+(v-.5)/s):at(over,.5+(v-.5)/s);
  }
  if(m==48||m==49){ // Rotate X, Rotate Y: media vuelta; a mitad de recorrido el plano queda de canto.
    float ang=t<.5?t*3.14159:(1.-t)*3.14159;
    vec2 q=tilt(S,t<.5?ang:-ang,m==48,4.);
    return t<.5?at(tex,q):at(over,q);
  }
  if(m==50){ // Cube: gira 90 grados alrededor del eje horizontal; la base sube y la capa superior entra por abajo.
    float th=t*1.5708, k=mix(1.,.547,sin(t*3.14159)), D=4.35;
    vec3 E=vec3(0,0,D), dir=normalize(vec3(S/k,0)-E);
    vec3 C=vec3(0,0,-1); float c=cos(th), sn=sin(th);
    mat3 R=mat3(1,0,0, 0,c,-sn, 0,sn,c); // columnas: y'=y c + z s; z'=-y s + z c
    vec4 res4=vec4(0); float best=1e9;
    for(int f=0;f<2;f++){
      vec3 c0=f==0?vec3(0,0,1):vec3(0,-1,0), U=vec3(1,0,0), V=f==0?vec3(0,1,0):vec3(0,0,1);
      vec3 P=C+R*c0, Uw=R*U, Vw=R*V, N=cross(Uw,Vw);
      if(N.z<=1e-4) continue;
      float l=dot(P-E,N)/dot(dir,N); if(l<=0.||l>=best) continue;
      vec3 h=E+dir*l-P; vec2 xy=vec2(dot(h,Uw),dot(h,Vw));
      if(abs(xy.x)>1.||abs(xy.y)>1.) continue;
      best=l; vec2 q=vec2(xy.x*.5+.5,.5-xy.y*.5);
      res4=f==0?texture(tex,q):texture(over,q);
    }
    return res4;
  }
  if(m==51){ // Side by Side: a mitad de recorrido, capa superior a la izquierda y base a la derecha, cada una al 48.7 %.
    vec2 P=vec2(.2435,.243), L=vec2(.2497,.493), Rr=vec2(.7497,.493);
    vec2 h=t<=.5?mix(vec2(.5),P,2.*t):mix(P,vec2(.5),2.*t-1.);
    vec2 ca=t<=.5?mix(vec2(.5),Rr,2.*t):mix(Rr,vec2(1.6,.5),2.*t-1.);
    vec2 cb=t<=.5?mix(vec2(-.6,.5),L,2.*t):mix(L,vec2(.5),2.*t-1.);
    vec2 ha=t<=.5?h:P, hb=t<=.5?P:h;
    return over4(rect(tex,v,ca,ha),rect(over,v,cb,hb));
  }
  if(m==52){ // PiP: la capa superior, con alfa igual al avance, en un recuadro arriba a la derecha; luego ocupa todo.
    vec2 C=vec2(.825,.1986), H=vec2(.15,.1486);
    vec4 r=t<=.5?rect(over,v,C,H):rect(over,v,mix(C,vec2(.5),2.*t-1.),mix(H,vec2(.5),2.*t-1.));
    r.a*=t;
    return over4(a,r);
  }
  if(m==53){ // Tile: la imagen se repite en horizontal, 4 copias a mitad de recorrido.
    float n=t<=.5?1.+6.*t:1.+6.*(1.-t); vec2 q=vec2(fract(v.x*n),v.y);
    return t<=.5?texture(tex,q):texture(over,q);
  }
  if(m==54) return v.y<t?b:a; // Parts
  if(m==55){ // Multi Task: a mitad de recorrido, dos paneles en ligera perspectiva (medidos en la captura a 0.5):
    // base a la izquierda (franja u .204-.769) y capa superior a la derecha (v 0-.77). Entra y sale por los lados.
    vec2 F0=vec2(0,1), FT=vec2(0), FB=vec2(1);
    vec2 Ax=vec2(0,.495), At=vec2(.163,.188), Ab=vec2(.836,.811), Au=vec2(.204,.769), Av=vec2(0,1);
    vec2 Bx=vec2(.505,1), Bt=vec2(.188,.163), Bb=vec2(.811,.836), Bu=vec2(.204,.769), Bv=vec2(0,.77);
    vec4 pa, pb;
    if(t<=.5){ float s=2.*t;
      pa=quad(tex,v,mix(F0,Ax,s),mix(FT,At,s),mix(FB,Ab,s),mix(F0,Au,s),mix(F0,Av,s));
      pb=quad(over,v,mix(Bx+.6,Bx,s),Bt,Bb,Bu,Bv);
    } else { float s=2.*t-1.;
      pa=quad(tex,v,mix(Ax,Ax-.6,s),At,Ab,Au,Av);
      pb=quad(over,v,mix(Bx,F0,s),mix(Bt,FT,s),mix(Bb,FB,s),mix(Bu,F0,s),mix(Bv,F0,s));
    }
    return over4(pa,pb);
  }
  if(m==56) return fract(beat)<t?b:a; // TimeSwitcher: alterna al ritmo, la opacidad decide cuánto del pulso muestra la capa superior.
  if(m==57){ // JitterBug: salta entre capas cuadro a cuadro con un temblor.
    float r=hash(vec2(floor(time*15.),3.)); vec2 j=(vec2(hash(vec2(r,1.)),hash(vec2(r,2.)))-.5)*.02*tri;
    return r<t?texture(over,v+j):texture(tex,v+j);
  }
  if(m==58){ // Twitch: tiembla y se apaga hacia la mitad; la capa superior vuelve igual.
    float k=t<.5?2.*t:2.-2.*t; float r=hash(vec2(floor(time*20.),floor(v.y*40.)));
    vec2 q=v+vec2((r-.5)*.1*k,0.); vec4 c=t<.5?at(tex,q):at(over,q);
    return c*(1.-k);
  }
  return b;
}`;
