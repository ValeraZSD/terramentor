const SOFTWARE = /swiftshader|llvmpipe|softpipe|basic render/i;
let answer: boolean | null = null;

/** Whether a real graphics card will draw the globe. Software that pretends to be one takes seconds a frame. */
export function canPaint(): boolean {
    if (answer !== null) return answer;
    if (typeof WebGL2RenderingContext === 'undefined' || typeof Worker === 'undefined') return (answer = false);
    const g = document.createElement('canvas').getContext('webgl2', { failIfMajorPerformanceCaveat: true });
    if (!g) return (answer = false);
    const info = g.getExtension('WEBGL_debug_renderer_info');
    answer = !SOFTWARE.test(String(g.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : g.RENDERER)));
    g.getExtension('WEBGL_lose_context')?.loseContext();
    return answer;
}
