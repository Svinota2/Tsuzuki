package local.tsuzuki.tv;

import android.content.Context;
import android.opengl.GLES20;
import androidx.media3.common.VideoFrameProcessingException;
import androidx.media3.common.util.GlProgram;
import androidx.media3.common.util.GlUtil;
import androidx.media3.common.util.Size;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.effect.BaseGlShaderProgram;
import androidx.media3.effect.GlEffect;

/** Single Media3 GPU stage. The A/B seam uses original vs reconstructed pixels from
 * one decoded RGB texture, not a second player. Mode/budget are chosen on the UI
 * thread, live split and bypass are volatile uniforms read by the GL thread. */
@UnstableApi
final class AnimeReconstructionEffect implements GlEffect {
    static final class Controls {
        volatile int split;
        volatile boolean bypass;
        // Set only after the actual shader has drawn a frame. UI uses it to indicate active effect.
        volatile boolean rendered;
    }

    private final int width, height, mode, tier;
    private final Controls controls;
    AnimeReconstructionEffect(int width, int height, int mode, int tier, Controls controls) {
        this.width=width; this.height=height; this.mode=mode; this.tier=tier; this.controls=controls;
    }

    @Override public BaseGlShaderProgram toGlShaderProgram(Context context, boolean useHdr)
            throws VideoFrameProcessingException {
        if (useHdr) throw new VideoFrameProcessingException("Reconstruction supports SDR only");
        return new Program(context);
    }

    private final class Program extends BaseGlShaderProgram {
        private final GlProgram gl;
        private int sourceW, sourceH, outW;
        private boolean noUsefulOutput;
        Program(Context context) throws VideoFrameProcessingException {
            super(false, 1);
            try {
                gl=new GlProgram(context,"anime-boost.vert","anime-boost.frag");
                gl.setBufferAttribute("aPos",new float[]{-1f,-1f, 1f,-1f, -1f,1f, 1f,1f},2);
            } catch (Exception error) { throw new VideoFrameProcessingException(error); }
        }
        @Override public Size configure(int w,int h) {
            sourceW=w; sourceH=h;
            // Do not downscale an unexpectedly changed ABR rendition to meet an old target.
            float scale=Math.min((float)width/w,(float)height/h);
            noUsefulOutput=scale<0.999f || (mode!=3 && scale<1.025f);
            scale=Math.max(1f,scale);
            outW=Math.max(w,Math.round(w*scale));
            return new Size(outW,Math.max(h,Math.round(h*scale)));
        }
        @Override public void drawFrame(int texture,long time) throws VideoFrameProcessingException {
            try {
                gl.use();
                gl.setSamplerTexIdUniform("uTexture",texture,0);
                gl.setFloatsUniform("uSize",new float[]{sourceW,sourceH});
                gl.setFloatUniform("uMode",mode);
                gl.setFloatUniform("uLite",tier>0?1f:0f);
                gl.setFloatUniform("uSplit",Math.max(0,Math.min(100,controls.split))/100f);
                gl.setFloatUniform("uDivider",2f/outW);
                boolean bypass=controls.bypass || noUsefulOutput;
                gl.setFloatUniform("uBypass",bypass?1f:0f);
                gl.bindAttributesAndUniforms();
                GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP,0,4);
                GlUtil.checkGlError();
                controls.rendered=!bypass;
            } catch (Exception error) { throw new VideoFrameProcessingException(error,time); }
        }
        @Override public void release() throws VideoFrameProcessingException {
            try { gl.delete(); }
            catch (GlUtil.GlException e) { throw new VideoFrameProcessingException(e); }
            finally { super.release(); }
        }
    }
}
