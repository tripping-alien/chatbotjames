const initWebGLBackground = () => {
    const canvas = document.createElement('canvas');
    canvas.id = 'webgl-bg';
    canvas.style.position = 'fixed';
    canvas.style.top = '0';
    canvas.style.left = '0';
    canvas.style.width = '100vw';
    canvas.style.height = '100vh';
    canvas.style.zIndex = '-1';
    canvas.style.pointerEvents = 'none';
    document.body.appendChild(canvas);

    // `webgl` is standard; `experimental-webgl` is the older Safari/iOS alias
    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (!gl) return; // Fallback silently if WebGL is not supported

    const vertexShaderSource = `
        attribute vec2 position;
        void main() {
            gl_Position = vec4(position, 0.0, 1.0);
        }
    `;

    // Cyberpunk perspective grid shader (mediump for 2x mobile GPU ALU throughput)
    const fragmentShaderSource = `
        precision mediump float;
        uniform vec2 u_resolution;
        uniform float u_time;
        uniform float u_light;

        void main() {
            vec2 uv = gl_FragCoord.xy / u_resolution.xy;
            uv = uv * 2.0 - 1.0;
            uv.x *= u_resolution.x / u_resolution.y;

            // Base dark background
            vec3 bgColor = vec3(0.02, 0.035, 0.075); // Dark blue-gray

            // Move the horizon line up a bit
            float y = uv.y + 0.3;
            
            // Render the grid on the floor
            vec3 color = bgColor;
            if (y < 0.0) {
                float z = 1.0 / abs(y);
                vec2 floorUV = vec2(uv.x * z, z - u_time * 1.5);
                
                vec2 grid = abs(fract(floorUV * 2.0) - 0.5);
                float line = smoothstep(0.4, 0.45, max(grid.x, grid.y));
                
                // Fade into the distance
                float depthFade = exp(-z * 0.15);
                vec3 gridColor = vec3(0.0, 0.95, 1.0) * line * depthFade * 0.15; // Cyan lines
                
                color += gridColor;
            }

            // Render a faint matrix rain/noise on the top half.
            // NOTE: mod() clamps the sin() input to [0, 2π] before the large multiplier
            // to prevent NaN/Inf on Nvidia GPUs where sin() of large values may overflow.
            if (y >= 0.0) {
                float sinInput = mod(dot(uv.xy + u_time * 0.1, vec2(12.9898, 78.233)), 6.2831853);
                float noise = fract(sin(sinInput) * 43758.5453);
                color += vec3(0.0, 1.0, 0.4) * noise * 0.015;
            }

            if (u_light > 0.5) {
                // Light theme: soft cool-grey base with purple/blue/red tinted grid
                float lum = dot(color, vec3(0.299, 0.587, 0.114));
                float g = clamp(lum * 6.0, 0.0, 1.0);
                vec3 gridAccent = mix(vec3(0.43, 0.25, 0.72), vec3(0.20, 0.36, 0.78), 0.5 + 0.5 * sin(uv.x * 2.5 + u_time * 0.4));
                gridAccent = mix(gridAccent, vec3(0.76, 0.20, 0.24), clamp(0.35 - abs(y) * 0.9, 0.0, 0.35));
                vec3 light = mix(vec3(0.89, 0.90, 0.92), gridAccent, g * 0.72);
                color = light;
            }
            gl_FragColor = vec4(color, 1.0);
        }
    `;

    function compileShader(type, source) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
            console.error('Shader compilation error:', gl.getShaderInfoLog(shader));
            gl.deleteShader(shader);
            return null;
        }
        return shader;
    }

    const vertexShader = compileShader(gl.VERTEX_SHADER, vertexShaderSource);
    const fragmentShader = compileShader(gl.FRAGMENT_SHADER, fragmentShaderSource);
    if (!vertexShader || !fragmentShader) return;

    const program = gl.createProgram();
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        console.error('Program linking error:', gl.getProgramInfoLog(program));
        return;
    }

    // IMPORTANT: useProgram MUST come before resize() so that gl.uniform2f calls
    // inside resize() actually reach the active program. On Nvidia drivers, calling
    // uniform setters with no active program is a silent no-op, breaking u_resolution.
    gl.useProgram(program);

    // Fullscreen quad
    const vertices = new Float32Array([
        -1, -1,
         1, -1,
        -1,  1,
        -1,  1,
         1, -1,
         1,  1
    ]);

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);

    const positionLoc = gl.getAttribLocation(program, 'position');
    gl.enableVertexAttribArray(positionLoc);
    gl.vertexAttribPointer(positionLoc, 2, gl.FLOAT, false, 0, 0);

    const resolutionLoc = gl.getUniformLocation(program, 'u_resolution');
    const timeLoc = gl.getUniformLocation(program, 'u_time');
    const lightLoc = gl.getUniformLocation(program, 'u_light');
    const _reducedMotion = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    let startTime = Date.now();
    let _paused = false;
    let _rafId = null;
    let _lastFrameTs = 0;
    const FRAME_INTERVAL_MS = 33; // ~30 FPS cap to preserve battery & WebGPU inference bandwidth

    function drawFrame() {
        const time = (Date.now() - startTime) / 1000.0;
        gl.uniform1f(timeLoc, time);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
    }

    const applyTheme = () => {
        const light = document.documentElement.getAttribute('data-theme') === 'light';
        gl.uniform1f(lightLoc, light ? 1.0 : 0.0);
        if (_reducedMotion) drawFrame();
    };
    applyTheme();
    new MutationObserver(applyTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    function resize() {
        // Cap DPR at 1.0: a soft atmospheric background grid looks identical at 1x
        // while cutting mobile GPU fragment workload by 9x–16x on 3x–4x screens.
        const dpr = Math.min(window.devicePixelRatio || 1, 1.0);
        canvas.width = Math.max(1, Math.floor(window.innerWidth * dpr));
        canvas.height = Math.max(1, Math.floor(window.innerHeight * dpr));
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.uniform2f(resolutionLoc, canvas.width, canvas.height);
        if (_reducedMotion) drawFrame();
    }

    function render(ts) {
        _rafId = null;
        if (_paused || _reducedMotion) return;
        if (!ts || ts - _lastFrameTs >= FRAME_INTERVAL_MS) {
            _lastFrameTs = ts || performance.now();
            drawFrame();
        }
        _rafId = requestAnimationFrame(render);
    }

    function setPaused(shouldPause) {
        _paused = shouldPause;
        if (_paused) {
            if (_rafId !== null) {
                cancelAnimationFrame(_rafId);
                _rafId = null;
            }
        } else if (!_reducedMotion && _rafId === null) {
            _lastFrameTs = 0;
            _rafId = requestAnimationFrame(render);
        }
    }

    // Cancel RAF completely when tab is hidden to avoid waking the main thread & GPU
    document.addEventListener('visibilitychange', () => {
        setPaused(document.hidden);
    });

    // Debounce resize to avoid hammering the GPU during window drags
    let _resizeTimer = null;
    window.addEventListener('resize', () => {
        clearTimeout(_resizeTimer);
        _resizeTimer = setTimeout(resize, 150);
    });

    resize();
    if (_reducedMotion) {
        drawFrame();
    } else {
        _rafId = requestAnimationFrame(render);
    }
};

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initWebGLBackground);
} else {
    initWebGLBackground();
}
