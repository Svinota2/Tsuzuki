// Local spatial reconstruction. One decoded input, no learned model.
precision highp float;
varying vec2 vUV;
uniform sampler2D uTexture;
uniform vec2 uSize;
uniform float uMode;
uniform float uSplit;
uniform float uDivider;
uniform float uBypass;
uniform float uLite;
vec3 at(vec2 pos) {
    return texture2D(uTexture,(clamp(pos,vec2(0.0),uSize-1.0)+0.5)/uSize).rgb;
}
vec4 cubic(float t,float a) {
    float t2=t*t,t3=t2*t;
    return vec4(a*(t3-2.0*t2+t),(a+2.0)*t3-(a+3.0)*t2+1.0,
                -(a+2.0)*t3+(2.0*a+3.0)*t2-a*t,a*(t2-t3));
}
float w(vec3 c,vec3 center) {
    // Smooth only neighboring colors that differ by at most quantization-sized noise.
    // Including RGB differences protects isoluminant colored outlines.
    vec3 d=abs(c-center);
    return 1.0-smoothstep(0.025,0.095,max(d.r,max(d.g,d.b)));
}

  float Y(vec3 v){return dot(v,vec3(.2126,.7152,.0722));}
  vec3 shoulder(vec3 c,vec3 l,vec3 r,vec3 n,vec3 s){
    vec3 mn=min(c,min(min(l,r),min(n,s))), mx=max(c,max(max(l,r),max(n,s)));
    float contrast=max(max(mx.r-mn.r,mx.g-mn.g),mx.b-mn.b);
    float residual=Y(c-(l+r+n+s)*.25);
    float delta=clamp(residual*.95,-.072,.072)*smoothstep(.055,.245,contrast);
    return clamp(c+vec3(delta),mn,mx);
  }
  // Reconstruct along the lower-contrast diagonal, rather than averaging
  // across a sloping ink line. The decision is continuous and local. The
  // saddle guard prevents inventing connectivity in checkerboard textures.
  vec3 diagonal(vec3 tl,vec3 tr,vec3 bl,vec3 br,vec2 t,vec3 cubicColor){
    float mainD=length(tl-br), otherD=length(tr-bl);
    float strength=smoothstep(.04,.40,abs(mainD-otherD))*(1.-smoothstep(.10,.52,min(mainD,otherD)));
    vec3 alongMain=tl*(1.-max(t.x,t.y))+br*min(t.x,t.y)+tr*max(t.x-t.y,0.)+bl*max(t.y-t.x,0.);
    float z=t.x+t.y;
    vec3 alongOther=tl*max(1.-z,0.)+br*max(z-1.,0.)+tr*min(t.x,1.-t.y)+bl*min(t.y,1.-t.x);
    return mix(cubicColor,mainD<otherD?alongMain:alongOther,strength*.76);
  }
void main() {
    vec2 p=vUV*uSize-0.5,b=floor(p),t=fract(p);
    vec3 c11=at(b),c21=at(b+vec2(1.0,0.0));
    vec3 c12=at(b+vec2(0.0,1.0)),c22=at(b+vec2(1.0,1.0));
    vec3 original=mix(mix(c11,c21,t.x),mix(c12,c22,t.x),t.y);
    // Compare the two algorithms sampling the SAME original frame.
    if(uBypass>0.5 || vUV.x<uSplit || uSplit>=1.0) {
        gl_FragColor=vec4(original,1.0);
        return;
    }
    vec3 lo=min(min(c11,c21),min(c12,c22)),hi=max(max(c11,c21),max(c12,c22));
    vec3 a0=at(b+vec2(0.0,-1.0)),b0=at(b+vec2(1.0,-1.0));
    vec3 l1=at(b+vec2(-1.0,0.0)),r1=at(b+vec2(2.0,0.0));
    vec3 l2=at(b+vec2(-1.0,1.0)),r2=at(b+vec2(2.0,1.0));
    vec3 a3=at(b+vec2(0.0,2.0)),b3=at(b+vec2(1.0,2.0));
    float edge=max(max(hi.r-lo.r,hi.g-lo.g),hi.b-lo.b);
    float sharp=uMode<1.5?-0.5:-0.75;
    if(uMode>2.5) sharp=mix(-0.15,-0.75,smoothstep(0.04,0.22,edge));
    vec4 wx=cubic(t.x,sharp),wy=cubic(t.y,sharp);
    // Adaptive lite uses at most the eight extra cross samples, rather than corners.
    vec3 q00=uLite>0.5?a0:at(b+vec2(-1.0,-1.0));
    vec3 q30=uLite>0.5?b0:at(b+vec2(2.0,-1.0));
    vec3 q03=uLite>0.5?a3:at(b+vec2(-1.0,2.0));
    vec3 q33=uLite>0.5?b3:at(b+vec2(2.0,2.0));
    vec3 result=(q00*wx.x+a0*wx.y+b0*wx.z+q30*wx.w)*wy.x
               +(l1*wx.x+c11*wx.y+c21*wx.z+r1*wx.w)*wy.y
               +(l2*wx.x+c12*wx.y+c22*wx.z+r2*wx.w)*wy.z
               +(q03*wx.x+a3*wx.y+b3*wx.z+q33*wx.w)*wy.w;
    // Anti-ringing: never invent colors outside the nearest source texel range.
    result=clamp(result,lo,hi);
    if(uMode>2.5) {
        // Source-pixel conditional denoise reduces fine compression imperfections in flat areas
        // while leaving strong outlines intact, and keeps the signal within its local bounds.
        vec3 sum=original*2.0; float total=2.0;
        float n;
        n=w(c11,original);sum+=c11*n;total+=n;
        n=w(c21,original);sum+=c21*n;total+=n;
        n=w(c12,original);sum+=c12*n;total+=n;
        n=w(c22,original);sum+=c22*n;total+=n;
        n=w(a0,original);sum+=a0*n;total+=n;
        n=w(b0,original);sum+=b0*n;total+=n;
        n=w(l1,original);sum+=l1*n;total+=n;
        n=w(r1,original);sum+=r1*n;total+=n;
        n=w(l2,original);sum+=l2*n;total+=n;
        n=w(r2,original);sum+=r2*n;total+=n;
        n=w(a3,original);sum+=a3*n;total+=n;
        n=w(b3,original);sum+=b3*n;total+=n;
        if(uLite<0.5){
            // Low-amplitude block steps/bands: include a wider cross only if
            // its colors lie within the local range kernel. No temporal noise.
            vec3 e=at(b+vec2(-3.0,0.0));n=.65*w(e,original);sum+=e*n;total+=n;
            e=at(b+vec2(3.0,0.0));n=.65*w(e,original);sum+=e*n;total+=n;
            e=at(b+vec2(0.0,-3.0));n=.65*w(e,original);sum+=e*n;total+=n;
            e=at(b+vec2(0.0,3.0));n=.65*w(e,original);sum+=e*n;total+=n;
        }
        float flatWeight=(1.0-smoothstep(0.035,0.14,edge));
        result=mix(result,sum/total,flatWeight*0.78);
        // Sharpen actual contour transitions, not subtle flat-field noise.
        float contour=smoothstep(0.08,0.28,edge);
        result=diagonal(c11,c21,c12,c22,t,result+(result-original)*(0.18*contour));
        if(uLite<0.5){
            vec3 aa=shoulder(c11,l1,c21,a0,c12),bb=shoulder(c21,c11,r1,b0,c22);
            vec3 cc=shoulder(c12,l2,c22,c11,a3),dd=shoulder(c22,c12,r2,c21,b3);
            result+=mix(mix(aa,bb,t.x),mix(cc,dd,t.x),t.y)-original;
            lo=min(lo,min(min(aa,bb),min(cc,dd))); hi=max(hi,max(max(aa,bb),max(cc,dd)));
        }
        result=clamp(result,lo,hi);
    }
    if(uSplit>0.0 && uSplit<1.0 && vUV.x-uSplit<uDivider)
        result=mix(result,vec3(0.80,0.67,1.0),0.90);
    gl_FragColor=vec4(result,1.0);
}
