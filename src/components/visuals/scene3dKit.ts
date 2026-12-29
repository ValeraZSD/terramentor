/**
 * The toolkit a ```scene3d drawing is written against, as source text.
 *
 * A model asked to write three.js from nothing spends most of its code on the
 * parts every lesson scene shares and gets them wrong in ways that render
 * without an error: a camera inside the object or so far off it is a dot,
 * lights that leave the far side black, a white sphere on a white page, labels
 * drawn as 3D text that turns away from the reader, a canvas that grabs the one
 * finger a phone scrolls the page with. So the frame provides those parts and
 * the drawing names only its content: shapes at positions, the labels that
 * name them, captions, the viewpoints worth seeing from, and what moves on the
 * clock. `THREE` and `scene` stay in reach for anything the toolkit lacks.
 *
 * Runs inside the sandboxed frame after three.js (renderScene3d.ts writes the
 * document), in a document that cannot import anything, so it is plain script
 * with no imports. `tools/scene3d-gates.mjs` evaluates it against the real
 * three.js in a browser.
 *
 * Set by the host before it runs (`window.__s3`):
 *   palette   { bg, fg, muted, accent, hues: { blue: '#…', … } } — theme colours
 *   rootPx    the host's root font size, so labels follow the text-size setting
 *   validate  the hidden probe run: checks the drawing and reports what is wrong
 *   still     arrive held on the first frame until the host says play
 *   reduce    reduced motion: views jump instead of gliding
 *   text      the frame's few words, translated by the host
 */
export const SCENE3D_KIT_JS = String.raw`
(function () {
    var CFG = window.__s3 || {};
    var T = window.THREE;
    // The page's colours and the scene hues (renderScene3d.ts buildSceneDoc): the frame is only ever built with them.
    var P = CFG.palette;
    var WORDS = CFG.text || {};
    var problems = [];
    var report = function (msg) { if (problems.indexOf(msg) === -1) problems.push(msg); };

    /* ── colour: names from the theme, any other colour kept readable on the page ── */
    function hexRgb(h) {
        var m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(h || '').trim());
        if (!m) return null;
        var s = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
        return { r: parseInt(s.slice(0, 2), 16) / 255, g: parseInt(s.slice(2, 4), 16) / 255, b: parseInt(s.slice(4, 6), 16) / 255 };
    }
    function lin(c) { return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
    function lum(c) { return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b); }
    function ratio(a, b) { var x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
    function toHex(c) {
        var h = function (v) { return ('0' + Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16)).slice(-2); };
        return '#' + h(c.r) + h(c.g) + h(c.b);
    }
    var BG = hexRgb(P.bg) || { r: 1, g: 1, b: 1 };
    var FG = hexRgb(P.fg) || { r: 0.07, g: 0.07, b: 0.07 };
    // A colour keeps its hue and only moves its lightness away from the page
    // until it reads (palette.ts ensureContrast, the same rule on the host).
    function readable(rgb, min) {
        if (ratio(rgb, BG) >= min) return rgb;
        var col = new T.Color(rgb.r, rgb.g, rgb.b), hsl = {};
        col.getHSL(hsl, T.LinearSRGBColorSpace);
        var dir = lum(BG) < 0.5 ? 1 : -1, best = rgb;
        for (var i = 1; i <= 40; i++) {
            col.setHSL(hsl.h, hsl.s, Math.max(0, Math.min(1, hsl.l + dir * i * 0.02)), T.LinearSRGBColorSpace);
            var c = { r: col.r, g: col.g, b: col.b };
            best = c;
            if (ratio(c, BG) >= min) return c;
        }
        return best;
    }
    // Night is a body's unlit side or a shadow: dark on every page, lifted
    // only as far as it takes to part from a dark one. Ink is the page's text
    // colour and turns white on a dark page, so a part called black is night.
    var NIGHT = '#2b3038';
    var NAMED = { ink: P.fg, night: NIGHT, black: NIGHT, muted: P.muted, grey: P.muted, gray: P.muted, accent: P.accent };
    function colourOf(name, min) {
        var key = String(name == null ? 'blue' : name).trim().toLowerCase();
        if (NAMED[key] === NIGHT) min = Math.min(min == null ? 3 : min, 1.8);
        var hex = NAMED[key] || P.hues[key] || key;
        var rgb = hexRgb(hex);
        if (!rgb) {
            // three keeps a CSS name in linear light: read it back as sRGB,
            // as the hex values beside it are, or every named colour darkens.
            // A name three does not know it only warns about and leaves white.
            if (Object.prototype.hasOwnProperty.call(T.Color.NAMES, key)) {
                try { var c = new T.Color(key), s = { r: 0, g: 0, b: 0 }; c.getRGB(s, T.SRGBColorSpace); rgb = s; } catch (e) { rgb = null; }
            }
            if (!rgb) { report('the colour "' + name + '" is not a colour: use a name (blue, red, green, orange, purple, teal, pink, yellow, brown, grey, ink, night) or a #rrggbb value.'); rgb = hexRgb(P.hues.blue); }
        }
        return toHex(readable(rgb, min == null ? 3 : min));
    }

    /* ── stage ── */
    var stageEl = document.getElementById('s3-stage');
    var labelsEl = document.getElementById('s3-labels');
    var renderer;
    try {
        renderer = new T.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: !!CFG.validate, powerPreference: 'low-power' });
    } catch (e) {
        window.__s3fail('NOWEBGL: this device or browser cannot draw 3D here (WebGL 2 is unavailable).');
        return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);
    stageEl.insertBefore(renderer.domElement, labelsEl);
    var canvas = renderer.domElement;
    // A context the browser takes back (a GPU reset, a phone back from the
    // background) comes back empty: a scene that sleeps draws itself again.
    canvas.addEventListener('webglcontextrestored', function () { studio(); dirty = true; wake(); });
    // Bright light rolls off instead of clipping, and every hue stays its own.
    renderer.toneMapping = T.NeutralToneMapping;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = T.PCFShadowMap;
    var scene = new T.Scene();
    // What a surface reflects: a pale room with soft lamps round it, the same
    // from every side, so a ball looks round and a metal looks like metal.
    var lit = null;
    function studio() {
        var room = new T.Scene(), g = new T.SphereGeometry(10, 32, 16), c = [], pos = g.attributes.position;
        for (var i = 0; i < pos.count; i++) { var k = 0.32 + 0.6 * Math.pow((pos.getY(i) / 10 + 1) / 2, 1.4); c.push(k, k, k * 1.03); }
        g.setAttribute('color', new T.Float32BufferAttribute(c, 3));
        room.add(new T.Mesh(g, new T.MeshBasicMaterial({ vertexColors: true, side: T.BackSide })));
        for (var n = 0; n < 4; n++) {
            var a = n * Math.PI / 2 + 0.5, lamp = new T.Mesh(new T.PlaneGeometry(4, 3), new T.MeshBasicMaterial({ color: new T.Color(5, 5, 5), side: T.DoubleSide }));
            lamp.position.set(Math.cos(a) * 7, 5, Math.sin(a) * 7);
            lamp.lookAt(0, 0, 0);
            room.add(lamp);
        }
        var maker = new T.PMREMGenerator(renderer);
        if (lit) lit.dispose();
        lit = maker.fromScene(room, 0.03);
        scene.environment = lit.texture;
        scene.environmentIntensity = 0.6;
        maker.dispose();
        room.traverse(function (o) { if (o.geometry) { o.geometry.dispose(); o.material.dispose(); } });
    }
    studio();
    // A narrow lens, as a textbook drawing is nearly flat: framed tight at
    // 35°, the near ball of a ring stood twice the size of the far ones.
    var camera = new T.PerspectiveCamera(24, 1.5, 0.01, 1000);
    // Light that travels with the camera: whichever side the reader turns to
    // is the lit side, so nothing they turn to see is in the dark.
    scene.add(new T.HemisphereLight(0xffffff, 0x8a8f99, 0.7));
    var key = new T.DirectionalLight(0xffffff, 2.3);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    // Wide-edged and half as deep as a real one: a hard dark edge across a
    // ball reads as a stain on it.
    key.shadow.radius = 9;
    key.shadow.intensity = 0.45;
    key.position.set(0.5, 0.8, 1);
    camera.add(key);
    camera.add(key.target);
    key.target.position.set(0, 0, -1);
    scene.add(camera);

    var made = [];
    // A coordinate left out is 0; one given that is not a number (a NaN from
    // a division) is reported, not quietly put at 0 where the probe would
    // take the misplaced part for a right one.
    function coord(p, i, name) {
        if (p[i] == null) return 0;
        var n = +p[i];
        if (!isFinite(n)) { report((name || 'a point') + ' has a coordinate that is not a number (NaN): check divisions and variables used before they are set.'); return 0; }
        return n;
    }
    // A solid throws a shadow and takes one; a see-through part throws none.
    function shade(obj) {
        obj.traverse(function (x) {
            if (!x.isMesh || !x.material) return;
            var m = Array.isArray(x.material) ? x.material[0] : x.material;
            x.castShadow = !m.transparent || m.opacity > 0.9;
            x.receiveShadow = true;
        });
    }
    function finish(obj, o) {
        o = o || {};
        shade(obj);
        if (o.at) obj.position.set(coord(o.at, 0, 'at'), coord(o.at, 1, 'at'), coord(o.at, 2, 'at'));
        if (o.rot) obj.rotation.set(T.MathUtils.degToRad(coord(o.rot, 0, 'rot')), T.MathUtils.degToRad(coord(o.rot, 1, 'rot')), T.MathUtils.degToRad(coord(o.rot, 2, 'rot')));
        scene.add(obj);
        made.push(obj);
        return obj;
    }
    // What a part is made of: roughness, metalness, a clear coat over it.
    var LOOKS = { satin: [0.45, 0, 0.35], matte: [0.95, 0, 0], glossy: [0.18, 0, 1], metal: [0.28, 0.9, 0], glass: [0.06, 0, 1], glow: [0.6, 0, 0] };
    function surface(o) {
        o = o || {};
        var look = LOOKS[o.finish] || LOOKS.satin;
        var op = o.opacity == null ? (o.finish === 'glass' ? 0.28 : 1) : Math.max(0.05, Math.min(1, +o.opacity));
        var tint = colourOf(o.color, op < 1 ? 1.3 : 1.6);
        // A shaded solid is told from the page by its own light and shadow, so
        // it keeps its hue (a yellow Sun stays yellow on white); a thin line or
        // a label's dot has no shading and must read on its own (3:1).
        var m = new T.MeshPhysicalMaterial({
            color: tint, roughness: look[0], metalness: look[1], clearcoat: look[2], clearcoatRoughness: 0.3,
            emissive: o.finish === 'glow' ? tint : 0x000000, emissiveIntensity: 0.85,
            transparent: op < 1, opacity: op, depthWrite: op >= 1, side: op < 1 ? T.DoubleSide : T.FrontSide,
        });
        m.userData.base = op;
        return m;
    }
    function v3(p, name) {
        if (p && p.isVector3) return p.clone();
        if (p && p.isObject3D) { var w = new T.Vector3(); p.getWorldPosition(w); return w; }
        if (!p || p.length < 2) { report((name || 'a point') + ' must be [x, y, z].'); return new T.Vector3(); }
        return new T.Vector3(coord(p, 0, name), coord(p, 1, name), coord(p, 2, name));
    }
    var api = {};
    api.THREE = T;
    api.scene = scene;
    api.sphere = function (o) { o = o || {}; return finish(new T.Mesh(new T.SphereGeometry(o.r || 1, 48, 32), surface(o)), o); };
    api.box = function (o) {
        o = o || {}; var s = o.size || [1, 1, 1];
        return finish(new T.Mesh(new T.BoxGeometry(+s[0] || 1, +s[1] || 1, +s[2] || 1), surface(o)), o);
    };
    api.cylinder = function (o) { o = o || {}; return finish(new T.Mesh(new T.CylinderGeometry(o.r || 0.5, o.r || 0.5, o.h || 1, 40), surface(o)), o); };
    api.cone = function (o) { o = o || {}; return finish(new T.Mesh(new T.ConeGeometry(o.r || 0.5, o.h || 1, 40), surface(o)), o); };
    api.torus = function (o) { o = o || {}; return finish(new T.Mesh(new T.TorusGeometry(o.r || 1, o.tube || 0.15, 24, 96), surface(o)), o); };
    api.plane = function (o) {
        o = o || {}; var s = o.size || [6, 6];
        var g = new T.PlaneGeometry(+s[0] || 6, +s[1] || 6);
        g.rotateX(-Math.PI / 2);
        return finish(new T.Mesh(g, surface(o)), o);
    };
    // Any other shape, from a three.js geometry of the drawing's own (a lathe, an
    // extrusion, a surface of points), in the same materials and light.
    api.solid = function (geometry, o) {
        if (!geometry || !geometry.isBufferGeometry) { report('solid() takes a three.js geometry first: solid(new THREE.LatheGeometry(points, 48), {color: "red"}).'); return finish(new T.Group()); }
        if (!geometry.attributes.normal) geometry.computeVertexNormals();
        var m = surface(o);
        m.side = T.DoubleSide;
        return finish(new T.Mesh(geometry, m), o);
    };
    // A solid stick from one point to another: a bond, a rod, a beam, a bone.
    function between(a, b, r, mat, head) {
        var dir = new T.Vector3().subVectors(b, a);
        var len = dir.length();
        var g = new T.Group();
        if (len < 1e-6) return g;
        var shaft = head ? Math.max(len - head * 2.6, len * 0.55) : len;
        var m = new T.Mesh(new T.CylinderGeometry(r, r, shaft, 20), mat);
        m.position.y = shaft / 2;
        g.add(m);
        if (head) {
            var h = new T.Mesh(new T.ConeGeometry(head, len - shaft, 24), mat);
            h.position.y = shaft + (len - shaft) / 2;
            g.add(h);
        }
        g.position.copy(a);
        g.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), dir.normalize());
        // A label on it names its middle (a rod) or near its head (an arrow).
        g.userData.anchor = new T.Vector3(0, len * (head ? 0.72 : 0.5), 0);
        return g;
    }
    api.rod = function (a, b, o) { o = o || {}; return finish(between(v3(a, 'rod start'), v3(b, 'rod end'), o.r || 0.08, surface(o), 0)); };
    api.arrow = function (a, b, o) {
        o = o || {};
        var A = v3(a, 'arrow start'), B = v3(b, 'arrow end');
        var len = A.distanceTo(B);
        var r = o.r || Math.max(0.03, Math.min(0.12, len * 0.035));
        return finish(between(A, B, r, surface(o), r * 2.4));
    };
    function lineMat(o) {
        o = o || {};
        var c = colourOf(o.color == null ? 'muted' : o.color, 3);
        return o.dashed
            ? new T.LineDashedMaterial({ color: c, dashSize: o.dash || 0.25, gapSize: o.dash || 0.18, transparent: true })
            : new T.LineBasicMaterial({ color: c, transparent: true });
    }
    api.line = function (points, o) {
        var pts = (points || []).map(function (p) { return v3(p, 'a line point'); });
        var l = new T.Line(new T.BufferGeometry().setFromPoints(pts), lineMat(o));
        // A dashed line from one point to another is a guide (where an axis
        // points, a line of sight): the frame need not hold all of it. A
        // dashed curve (a path, a plot) is framed whole.
        if (o && o.dashed) { l.computeLineDistances(); if (pts.length === 2) l.userData.guide = true; }
        if (pts.length) l.userData.anchor = v3(api.along(pts, 0.5));
        return finish(l);
    };
    api.ring = function (o) {
        o = o || {}; var r = o.r || 1, pts = [];
        for (var i = 0; i <= 128; i++) { var a = i / 128 * Math.PI * 2; pts.push(new T.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r)); }
        var l = new T.Line(new T.BufferGeometry().setFromPoints(pts), lineMat(o));
        if (o.dashed) l.computeLineDistances();
        // A label on a ring (an orbit, an equator) sits on the ring itself.
        l.userData.anchor = new T.Vector3(r * 0.7071, 0, r * 0.7071);
        return finish(l, o);
    };
    api.tube = function (points, o) {
        o = o || {};
        var pts = (points || []).map(function (p) { return v3(p, 'a tube point'); });
        if (pts.length < 2) { report('tube() needs at least two points.'); return finish(new T.Group()); }
        var curve = new T.CatmullRomCurve3(pts, !!o.closed);
        var r = o.r || 0.08, m = new T.Mesh(new T.TubeGeometry(curve, Math.max(32, pts.length * 6), r, 20, !!o.closed), surface(o));
        // A strand ends round, not in an open pipe's ragged edge.
        if (!o.closed && !m.material.transparent) [pts[0], pts[pts.length - 1]].forEach(function (p) {
            var cap = new T.Mesh(new T.SphereGeometry(r, 20, 14), m.material);
            cap.position.copy(p);
            m.add(cap);
        });
        m.userData.anchor = curve.getPointAt(0.5);
        return finish(m);
    };
    // Winds like a right-handed screw, as DNA and an alpha helix do: y is up and
    // z points at the reader, so the turn goes through -z. Negative turns wind the
    // other way, for a left-handed one (Z-DNA).
    api.helix = function (o) {
        o = o || {};
        var r = o.r || 1, h = o.height || 4, turns = o.turns || 2, ph = T.MathUtils.degToRad(o.phase || 0), at = o.at || [0, 0, 0], n = Math.max(24, Math.round(Math.abs(turns) * 48)), pts = [];
        for (var i = 0; i <= n; i++) {
            var k = i / n, a = ph + k * turns * Math.PI * 2;
            pts.push([at[0] + Math.cos(a) * r, at[1] - h / 2 + k * h, at[2] - Math.sin(a) * r]);
        }
        return pts;
    };
    api.group = function () {
        var g = new T.Group();
        for (var i = 0; i < arguments.length; i++) if (arguments[i] && arguments[i].isObject3D) g.attach(arguments[i]);
        return finish(g);
    };
    // A group that turns about a point of its own: a hinge, a lever's pivot.
    api.pivot = function (at) {
        var g = new T.Group();
        g.position.copy(v3(at, 'a pivot'));
        scene.add(g);
        made.push(g);
        for (var i = 1; i < arguments.length; i++) if (arguments[i] && arguments[i].isObject3D) g.attach(arguments[i]);
        return g;
    };
    api.fade = function (obj, k) {
        if (!obj || !obj.traverse) return;
        k = Math.max(0, Math.min(1, +k || 0));
        obj.visible = k > 0.001;
        obj.traverse(function (o) {
            var ms = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
            ms.forEach(function (m) {
                var base = m.userData.base == null ? (m.userData.base = m.opacity) : m.userData.base;
                m.opacity = base * k;
                // Whether a material is see-through is compiled into its
                // shader: an opaque one drawn at half strength stays solid
                // until it is told to rebuild.
                var see = m.opacity < 1;
                if (m.transparent !== see) { m.transparent = see; m.needsUpdate = true; }
                if (m.isMeshStandardMaterial) m.depthWrite = m.opacity >= 1;
            });
            if (o.isMesh) o.castShadow = !!ms.length && ms[0].opacity > 0.9;
        });
        labels.forEach(function (l) { if (l.target === obj || isInside(l.target, obj)) l.fade = k; });
    };
    function isInside(a, b) { for (var o = a && a.parent; o; o = o.parent) if (o === b) return true; return false; }
    api.deg = function (d) { return d * Math.PI / 180; };
    api.lerp = function (a, b, k) { return a + (b - a) * k; };
    api.ease = function (k) { k = Math.max(0, Math.min(1, k)); return k * k * (3 - 2 * k); };
    // How far into the stretch from a to b the time t is: 0 before, 1 after, smooth between.
    api.progress = function (t, a, b) { return api.ease((t - a) / Math.max(1e-6, b - a)); };
    // The point a fraction k along a path of points (k from 0 to 1).
    api.along = function (points, k) {
        var pts = (points || []).map(function (p) { return v3(p, 'a path point'); });
        if (!pts.length) return [0, 0, 0];
        if (pts.length === 1) return pts[0].toArray();
        var lens = [0], total = 0;
        for (var i = 1; i < pts.length; i++) { total += pts[i].distanceTo(pts[i - 1]); lens.push(total); }
        var d = Math.max(0, Math.min(1, k)) * total;
        for (var j = 1; j < pts.length; j++) if (lens[j] >= d) {
            var seg = lens[j] - lens[j - 1], f = seg > 0 ? (d - lens[j - 1]) / seg : 0;
            return pts[j - 1].clone().lerp(pts[j], f).toArray();
        }
        return pts[pts.length - 1].toArray();
    };

    /* ── words: title, caption, labels pinned to points ── */
    var titleEl = document.getElementById('s3-title');
    var started = false, wordChanges = 0;
    var captionEl = document.getElementById('s3-caption');
    api.title = function (text) { titleEl.textContent = String(text || ''); titleEl.hidden = !text || !!CFG.thumb; };
    var captionNow = null, captionTimer = 0, captionShownAt = -1e9;
    captionEl.hidden = true;
    function showCaption() {
        captionTimer = 0;
        captionEl.textContent = captionNow;
        captionEl.style.opacity = 1;
        captionShownAt = performance.now();
    }
    api.caption = function (text) {
        text = String(text == null ? '' : text);
        captionEl.hidden = !!CFG.thumb;
        if (text === captionNow) return;
        var first = captionNow === null;
        captionNow = text;
        wordChanges++;
        // A fade already under way shows the newest words when it ends.
        if (captionTimer) return;
        // A caption that changes again within a moment (a number counting
        // up every 100 ms) is swapped in place: fading each change would
        // keep it hidden for as long as it counts.
        if (first || CFG.reduce || !started || performance.now() - captionShownAt < 600) { showCaption(); return; }
        // The old words leave before the new ones come.
        captionEl.style.opacity = 0;
        captionTimer = setTimeout(showCaption, 220);
    };
    var labels = [];
    // On a narrow stage a long name breaks into two lines at the space
    // nearest its middle: "sugar-phosphate backbone" stood 160 px wide
    // beside a helix about 80 px wide on a 300 px phone, found no room at
    // either side and lay across the strands. size() sets narrow.
    var narrow = false, LONG_NAME = 16;
    function wordsFor(s) {
        if (!narrow || s.length < LONG_NAME) return s;
        var cut = -1;
        for (var i = 0; i < s.length; i++) {
            if (s.charAt(i) === ' ' && (cut < 0 || Math.abs(i - s.length / 2) < Math.abs(cut - s.length / 2))) cut = i;
        }
        return cut < 0 ? s : s.slice(0, cut) + '\n' + s.slice(cut + 1);
    }
    function setWords(l) {
        var shown = l.num || wordsFor(l.text);
        if (shown === l.span.textContent) return false;
        l.span.textContent = shown;
        l.w = 0;
        return true;
    }
    api.label = function (target, text, o) {
        o = o || {};
        var el = document.createElement('div');
        el.className = 's3-label';
        var dot = document.createElement('i');
        var span = document.createElement('span');
        // The line from the dot to its words, drawn only when the words had
        // to stand off their point; without it a column of moved words reads
        // as a list, its dots as nobody's. Thin and in the words' colour, not
        // the part's: a bright line in a part's colour reads as a part.
        var lead = document.createElement('b');
        // Each name reads in its own direction (an Arabic name on an English page).
        span.dir = 'auto';
        span.textContent = String(text == null ? '' : text);
        el.appendChild(lead);
        el.appendChild(dot);
        el.appendChild(span);
        labelsEl.appendChild(el);
        var body = null;
        if (target && target.isObject3D) target.traverse(function (x) { if (!body && x.material && x.material.color) body = x; });
        var tint = o.color != null ? colourOf(o.color, 3) : body ? '#' + body.material.color.getHexString() : P.fg;
        // The one colour the part is drawn in, if it has one: what a key
        // under the stage (useKey) matches the name to.
        var hue = hueOf(target);
        // Where on its part a label points: the part's own anchor (a rod's
        // middle, a path's midpoint), else a group's middle, else its origin.
        if (!o.at && target && target.isObject3D && !target.userData.anchor && target.isGroup) {
            target.updateWorldMatrix(true, true);
            var bb = new T.Box3().setFromObject(target);
            if (!bb.isEmpty()) { target.userData.anchor = target.worldToLocal(bb.getCenter(new T.Vector3())); target.userData.boxed = true; }
        }
        // A shape built away from its origin (an outline in the scene's own
        // coordinates, a vase turned up from its foot) is named at its middle.
        if (target && target.isMesh && !target.userData.anchor && target.geometry) {
            target.geometry.computeBoundingBox();
            var mid = target.geometry.boundingBox;
            if (mid && !mid.isEmpty()) target.userData.middle = mid.getCenter(new T.Vector3());
        }
        // A label on a solid part stands BESIDE it, its dot on the part's
        // edge, so the words never cover what they name; one on a point, a
        // stick, a path or a see-through region sits on its point.
        var beside = !o.at && !!target && !!target.isObject3D && (target.isGroup
            ? !!target.userData.boxed
            : !!target.isMesh && !target.userData.anchor && !!body && body.material.opacity >= 1);
        dot.style.background = tint;
        var l = { el: el, span: span, dot: dot, lead: lead, tint: tint, target: target, at: o.at ? v3(o.at) : null, beside: beside, shown: true, fade: 1, hidden: false, w: 0, h: 0, text: span.textContent, hue: hue };
        setWords(l);
        labels.push(l);
        var handle = {
            text: function (s) { s = String(s); if (s !== l.text) { l.text = s; setWords(l); wordChanges++; } return handle; },
            // A name that comes or goes is a change the reader sees (the motion check counts it).
            show: function (on) { var s = on !== false; if (s !== l.shown) { l.shown = s; wordChanges++; } return handle; },
        };
        return handle;
    };
    // On a narrow stage, names on three or more parts that each have their
    // own colour leave the model for a key under it, a dot in the part's
    // colour beside each name, when one of them is long (one wordsFor
    // breaks): five names round a helix on a phone, "sugar-phosphate
    // backbone" among them, took every place beside it, and the last stood
    // off its point with a line across another's words. Short names stay
    // on their parts: C, H and Br on their atoms is how a molecule is drawn,
    // and a key of them read worse than the atoms named in place. The key
    // holds every name, those not shown at the moment faded, so it keeps one
    // height while the model moves: one made of the names shown would come
    // and go as they do. SIX or more names whose parts share colours (a cell's
    // organelles) leave a number on each part and the key lists the names by
    // number: eleven names on a 300 px stage covered the cell they named. Not in a
    // scene that moves, where a number must be followed and looked up at once.
    var keyEl = document.getElementById('s3-key'), keyNow = null;
    function apart(a, b) {
        var x = parseInt(a.slice(1), 16), y = parseInt(b.slice(1), 16);
        return Math.hypot((x >> 16) - (y >> 16), ((x >> 8) & 255) - ((y >> 8) & 255), (x & 255) - (y & 255)) > 60;
    }
    // The one colour a part is drawn in, if it has one: what a key under the
    // stage matches its name to.
    function hueOf(target) {
        var hues = {};
        if (target && target.isObject3D) target.traverse(function (x) { if (x.material && x.material.color) hues['#' + x.material.color.getHexString()] = 1; });
        var keys = Object.keys(hues);
        return keys.length === 1 ? keys[0] : null;
    }
    function useKey() {
        var can = !!keyEl && narrow && !CFG.thumb && labels.length >= 3;
        // Read now: onFrame may have repainted a part since it was named.
        if (can) labels.forEach(function (l) { l.hue = hueOf(l.target); });
        var long = can
            // A name that breaks into two lines (wordsFor), not merely a long one:
            // a long single word stays on its part.
            && labels.some(function (l) { return wordsFor(l.text) !== l.text; });
        var on = long && labels.every(function (l, i) {
            return !!l.hue && labels.every(function (m, j) { return j <= i || (!!m.hue && apart(l.hue, m.hue)); });
        });
        // Two parts with one name share its number.
        var names = [];
        if (long && !on && !frames.length) labels.forEach(function (l) { if (names.indexOf(l.text) < 0) names.push(l.text); });
        var numbered = names.length >= 6;
        labels.forEach(function (l) { l.num = numbered ? String(names.indexOf(l.text) + 1) : ''; setWords(l); });
        var listed = on ? labels : numbered ? names.map(function (n) { return labels.filter(function (l) { return l.text === n; })[0]; }) : [];
        var now = (numbered ? '#' : '') + listed.map(function (l) { return l.hue + l.text; }).join('|');
        if (now !== keyNow) {
            keyNow = now;
            keyEl.textContent = '';
            listed.forEach(function (l) {
                var item = document.createElement('span'), dot = document.createElement(numbered ? 'b' : 'i');
                if (numbered) dot.textContent = l.num;
                else dot.style.background = l.hue;
                item.dir = 'auto';
                item.appendChild(dot);
                item.appendChild(document.createTextNode(l.text));
                keyEl.appendChild(item);
            });
            keyEl.hidden = !listed.length;
            labelsEl.hidden = on;
        }
        // A name whose part is hidden (fade(part, 0)) is dimmed as one not shown.
        listed.forEach(function (one, i) {
            var seen = labels.some(function (l) { return (l === one || (numbered && l.text === one.text)) && l.shown && l.fade > 0.01 && !(l.target && l.target.isObject3D && !visibleUp(l.target)); });
            keyEl.children[i].style.opacity = seen ? '' : '0.45';
        });
        return on;
    }
    function anchorOf(l) {
        if (l.target && l.target.isObject3D) {
            var w = new T.Vector3();
            var local = l.at || l.target.userData.anchor || l.target.userData.middle;
            if (local) { w.copy(local); l.target.localToWorld(w); } else l.target.getWorldPosition(w);
            return w;
        }
        return l.at || v3(l.target, 'a label point');
    }

    /* ── clock ── */
    var frames = [];
    var loopLen = 0;
    api.onFrame = function (fn) { if (typeof fn === 'function') frames.push(fn); };
    api.loop = function (seconds) { loopLen = Math.max(0, +seconds || 0); };
    var t = 0, playing = !CFG.still, lastReal = 0;
    function at(time) {
        var tt = loopLen ? ((time % loopLen) + loopLen) % loopLen : time;
        for (var i = 0; i < frames.length; i++) frames[i](tt, 1 / 60);
    }

    /* ── views and the reader's hands ── */
    var viewList = [];
    api.views = function (map) {
        viewList = [];
        Object.keys(map || {}).forEach(function (name) {
            var v = map[name];
            var spec = Array.isArray(v) ? { from: v } : (v || {});
            viewList.push({ name: name, from: spec.from || [1, 0.6, 1], look: spec.look || null, zoom: +spec.zoom || 1 });
        });
    };
    var cam = { yaw: 0.8, pitch: 0.35, dist: 10, target: new T.Vector3() };
    // The scene's extent over its whole clock (box, centre, radius), and the
    // pixels a label beside a part needs at the stage's sides.
    var fit = { center: new T.Vector3(), r: 1, box: null, pts: null, room: 12 };
    var tween = null, current = -1, dirty = true;
    function place() {
        var cp = Math.cos(cam.pitch);
        camera.position.set(
            cam.target.x + cam.dist * cp * Math.sin(cam.yaw),
            cam.target.y + cam.dist * Math.sin(cam.pitch),
            cam.target.z + cam.dist * cp * Math.cos(cam.yaw));
        camera.lookAt(cam.target);
        // Never a hair from the camera: a near plane of 0.00025 against a far
        // one of tens of units leaves thin and touching parts fighting.
        camera.near = Math.max(0.001, cam.dist * 0.02, (cam.dist - fit.r * 4) * 0.25);
        camera.far = cam.dist + fit.r * 6;
        camera.updateProjectionMatrix();
        // The lamp goes with the reader, up and to the right, and its shadows
        // are measured on the scene, small or large.
        var sr = Math.max(1e-3, fit.r), sc = key.shadow.camera;
        key.target.position.set(0, 0, -cam.dist);
        key.position.set(0.5, 0.95, 1.5).setLength(sr * 4).add(key.target.position);
        sc.left = sc.bottom = -sr * 1.5; sc.right = sc.top = sr * 1.5; sc.near = sr * 0.5; sc.far = sr * 8;
        sc.updateProjectionMatrix();
        key.shadow.normalBias = sr * 0.012;
        dirty = true;
    }
    function fitDistance(r) {
        var v = T.MathUtils.degToRad(camera.fov);
        var h = 2 * Math.atan(Math.tan(v / 2) * camera.aspect);
        return r / Math.sin(Math.min(v, h) / 2) * 1.04;
    }
    // The closest the camera can stand, looking from yaw/pitch, with every
    // point of the scene (fit.pts, over its whole clock) on the stage and
    // room at the sides for the labels that stand beside their parts; and
    // where it looks, moved so the scene sits in the middle of the stage
    // rather than round the centre of its box, which from an angle is off
    // to one side of what is drawn.
    function tightPose(yaw, pitch, target) {
        var P = fit.pts;
        if (!P || !P.length) return { dist: fitDistance(fit.r), target: target };
        var f = new T.Vector3(Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw));
        var right = new T.Vector3().crossVectors(camera.up, f).normalize();
        var up = new T.Vector3().crossVectors(f, right);
        var W = Math.max(1, stageEl.clientWidth), H = Math.max(1, stageEl.clientHeight);
        var tanV = Math.tan(T.MathUtils.degToRad(camera.fov) / 2), tanH = tanV * camera.aspect;
        // Room for the words at the sides, but never more than a slice of the
        // stage: the widest label held clear on both sides of a phone left the
        // scene a third of its width, and a label with no room outside its
        // part takes the inner side or a line to its point instead.
        var room = Math.min(fit.room, W * 0.12);
        var kx = (W / 2 - room) / (W / 2), ky = Math.max(0.5, (H / 2 - 16) / (H / 2));
        var at = target.clone(), need = 0;
        for (var round = 0; round < 4; round++) {
            need = 0;
            var i, cx, cy, cz, x, y, z, r;
            for (i = 0; i < P.length; i += 4) {
                cx = P[i] - at.x; cy = P[i + 1] - at.y; cz = P[i + 2] - at.z; r = P[i + 3];
                z = cx * f.x + cy * f.y + cz * f.z;
                x = cx * right.x + cy * right.y + cz * right.z;
                y = cx * up.x + cy * up.y + cz * up.z;
                need = Math.max(need, z + (Math.abs(x) + r) / (tanH * kx), z + (Math.abs(y) + r) / (tanV * ky));
            }
            if (round === 3) break;
            // Where the points fall on the stage from there, -1 to 1 across.
            var l = Infinity, rt = -Infinity, lo = Infinity, hi = -Infinity;
            for (i = 0; i < P.length; i += 4) {
                cx = P[i] - at.x; cy = P[i + 1] - at.y; cz = P[i + 2] - at.z; r = P[i + 3];
                var d = Math.max(1e-6, need - (cx * f.x + cy * f.y + cz * f.z));
                x = cx * right.x + cy * right.y + cz * right.z;
                y = cx * up.x + cy * up.y + cz * up.z;
                l = Math.min(l, (x - r) / (d * tanH)); rt = Math.max(rt, (x + r) / (d * tanH));
                lo = Math.min(lo, (y - r) / (d * tanV)); hi = Math.max(hi, (y + r) / (d * tanV));
            }
            var mx = (l + rt) / 2, my = (lo + hi) / 2;
            if (Math.abs(mx) < 0.005 && Math.abs(my) < 0.005) break;
            at.addScaledVector(right, mx * need * tanH).addScaledVector(up, my * need * tanV);
        }
        // A little to spare: a sphere's edge seen off the axis, and the
        // corners of a long mesh between its sampled points, reach past them.
        return { dist: need * 1.04, target: at };
    }
    function poseOf(view) {
        var d = v3(view.from, 'a view direction');
        if (d.lengthSq() < 1e-9) d.set(1, 0.6, 1);
        d.normalize();
        var target = view.look ? v3(view.look, 'a view target') : fit.center.clone();
        var yaw = Math.atan2(d.x, d.z);
        var pitch = Math.max(-1.53, Math.min(1.53, Math.asin(Math.max(-1, Math.min(1, d.y)))));
        // A close look at one point frames a share of the scene round it; a
        // view of the whole frames it as tight as this side of it allows, but
        // never so close that turning it a little loses much of it. That
        // floor is measured on the stage's height, so a stage shortened for
        // a wide, flat model lowers it as much: else the model shrinks with it.
        if (view.look) return { yaw: yaw, pitch: pitch, dist: fitDistance(fit.r / Math.max(1, view.zoom)), target: target };
        var tight = tightPose(yaw, pitch, target);
        return { yaw: yaw, pitch: pitch, dist: Math.max(tight.dist, fitDistance(fit.r) * 0.6 * squatK) / Math.max(0.2, view.zoom), target: tight.target };
    }
    function goTo(i, instant) {
        var v = viewList[i];
        if (!v) return;
        current = i;
        markView();
        var to = poseOf(v);
        if (instant || CFG.reduce) {
            cam.yaw = to.yaw; cam.pitch = to.pitch; cam.dist = to.dist; cam.target.copy(to.target);
            // An idle scene (still, or less motion asked for) draws only when woken.
            tween = null; place(); wake(); return;
        }
        var dy = to.yaw - cam.yaw;
        while (dy > Math.PI) dy -= Math.PI * 2;
        while (dy < -Math.PI) dy += Math.PI * 2;
        tween = { t0: performance.now(), ms: 750, from: { yaw: cam.yaw, pitch: cam.pitch, dist: cam.dist, target: cam.target.clone() }, to: { yaw: cam.yaw + dy, pitch: to.pitch, dist: to.dist, target: to.target } };
        wake();
    }
    // The Settings sample, switched on, turns once round and stops where it
    // started: the 3D card's "yes, this one", as the flock's is a push.
    window.__s3nudge = function () {
        if (CFG.reduce) return;
        tween = { t0: performance.now(), ms: 1400, from: { yaw: cam.yaw, pitch: cam.pitch, dist: cam.dist, target: cam.target.clone() }, to: { yaw: cam.yaw + Math.PI * 2, pitch: cam.pitch, dist: cam.dist, target: cam.target.clone() } };
        wake();
    };
    var viewsEl = document.getElementById('s3-views');
    function markView() {
        Array.prototype.forEach.call(viewsEl.children, function (b, i) { b.setAttribute('aria-pressed', i === current ? 'true' : 'false'); });
    }
    function freeView() { if (current !== -1) { current = -1; markView(); } tween = null; }
    var pointers = new Map(), pinch = 0, pinchMid = 0, hint = document.getElementById('s3-turn');
    // Where the stage's own hint and Play button sit, which words keep off;
    // read again after the stage changes size or either goes.
    var hintBoxes = null;
    function turned() { if (hint) { hint.remove(); hint = null; hintBoxes = null; } }
    function active() { if (window.__s3active) window.__s3active(); }
    canvas.addEventListener('pointerdown', function (e) {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, far: 0, at: performance.now(), type: e.pointerType });
        try { canvas.setPointerCapture(e.pointerId); } catch (err) { }
        // A second finger makes this a pinch: no finger of it is a tap any more.
        if (pointers.size > 1) pointers.forEach(function (q) { q.many = true; });
        if (pointers.size === 2) {
            var ps = Array.from(pointers.values());
            pinch = Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y);
            pinchMid = (ps[0].y + ps[1].y) / 2;
        }
        active();
    });
    canvas.addEventListener('pointermove', function (e) {
        var p = pointers.get(e.pointerId);
        if (!p) return;
        var dx = e.clientX - p.x, dy = e.clientY - p.y;
        p.x = e.clientX; p.y = e.clientY;
        // How far it ever got from where it went down: a drag out and back is no tap.
        p.far = Math.max(p.far, Math.hypot(p.x - p.x0, p.y - p.y0));
        var turn = 4.2 / Math.max(240, canvas.clientWidth);
        if (pointers.size === 1) {
            // One finger turns the model sideways only: up and down belong to
            // the page, which the canvas leaves them to (touch-action: pan-y).
            cam.yaw -= dx * turn;
            if (p.type === 'mouse' || p.type === 'pen') cam.pitch = Math.max(-1.53, Math.min(1.53, cam.pitch + dy * turn));
        } else if (pointers.size === 2) {
            var ps = Array.from(pointers.values());
            var d = Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y);
            var mid = (ps[0].y + ps[1].y) / 2;
            if (pinch > 0 && d > 0) cam.dist = Math.max(fit.r * 0.6, Math.min(fit.r * 12, cam.dist * pinch / d));
            cam.pitch = Math.max(-1.53, Math.min(1.53, cam.pitch + (mid - pinchMid) * turn));
            pinch = d; pinchMid = mid;
        }
        freeView(); turned(); place(); wake(); active();
    });
    var lift = function (e) {
        var p = pointers.get(e.pointerId), alone = pointers.size === 1;
        pointers.delete(e.pointerId); pinch = 0;
        // A tap on the running model, one finger or button that turned nothing,
        // pauses it under the host's Play, as a click in a running sketch does.
        if (e.type === 'pointerup' && p && alone && !p.many && playing && frames.length && window.__s3tap
            && Math.max(p.far, Math.hypot(e.clientX - p.x0, e.clientY - p.y0)) < 6 && performance.now() - p.at < 500) window.__s3tap();
    };
    canvas.addEventListener('pointerup', lift);
    canvas.addEventListener('pointercancel', lift);
    // A plain wheel scrolls the page; Ctrl or Cmd with it zooms the model.
    canvas.addEventListener('wheel', function (e) {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        cam.dist = Math.max(fit.r * 0.6, Math.min(fit.r * 12, cam.dist * Math.exp(e.deltaY * 0.0015)));
        freeView(); place(); wake(); active();
    }, { passive: false });
    stageEl.addEventListener('keydown', function (e) {
        var step = 0.26, k = e.key;
        if (k === 'ArrowLeft') cam.yaw += step;
        else if (k === 'ArrowRight') cam.yaw -= step;
        else if (k === 'ArrowUp') cam.pitch = Math.min(1.53, cam.pitch + step);
        else if (k === 'ArrowDown') cam.pitch = Math.max(-1.53, cam.pitch - step);
        else if (k === '+' || k === '=') cam.dist = Math.max(fit.r * 0.6, cam.dist * 0.85);
        else if (k === '-' || k === '_') cam.dist = Math.min(fit.r * 12, cam.dist / 0.85);
        else return;
        e.preventDefault();
        freeView(); turned(); place(); wake(); active();
    });

    /* ── drawing a frame ── */
    var raycaster = new T.Raycaster();
    var frameNo = 0;
    // What can hide a name: a part one cannot see through. Behind water
    // drawn at a quarter opacity, the trench's name was dimmed as hidden.
    // three.js draws a material solid unless it is transparent, whatever its
    // opacity; a mesh hides names when any of its shown materials is solid.
    function hides(m) {
        return !m || (m.visible !== false && (!m.transparent || m.opacity >= 0.5));
    }
    // Whether point p lies inside mesh o: from p outwards, both faces
    // counted, an odd number of crossings is inside. A line through the seam
    // between two triangles crosses twice (a name at the centre of a box
    // seen square on), so three lines that cannot all hit seams vote.
    // The box test first keeps a flat plane in front from counting as one.
    var holdsBox = new T.Box3(), holdsRay = new T.Raycaster();
    var holdsDirs = [[0.267, 0.534, 0.802], [-0.732, 0.183, 0.656], [0.408, -0.816, 0.408]].map(function (d) { return new T.Vector3(d[0], d[1], d[2]).normalize(); });
    function holds(o, p) {
        if (!holdsBox.setFromObject(o).containsPoint(p)) return false;
        var ms = Array.isArray(o.material) ? o.material : [o.material];
        var sides = ms.map(function (m) { return m ? m.side : 0; });
        var odd = 0;
        try {
            ms.forEach(function (m) { if (m) m.side = T.DoubleSide; });
            holdsDirs.forEach(function (d) {
                holdsRay.set(p, d);
                if (holdsRay.intersectObject(o, false).length % 2 === 1) odd++;
            });
        } finally {
            ms.forEach(function (m, i) { if (m) m.side = sides[i]; });
        }
        return odd >= 2;
    }
    function solids() {
        var out = [];
        scene.traverse(function (o) {
            if (!o.isMesh || !visibleUp(o)) return;
            if (Array.isArray(o.material) ? o.material.some(hides) : hides(o.material)) out.push(o);
        });
        return out;
    }
    // A whole ball, not a cut or reshaped one: half a sphere framed as a ball
    // round its box left a cell drawn at half its size in an empty stage.
    function isBall(g) {
        if (g.type !== 'SphereGeometry') return false;
        var q = g.parameters || {}, b = freshBox(g), r = q.radius;
        return !!b && !(q.phiLength < 6.28) && !(q.thetaLength < 3.14) && ['x', 'y', 'z'].every(function (k) {
            return b.max[k] > r * 0.9 && b.max[k] < r * 1.01 && b.min[k] < -r * 0.9 && b.min[k] > -r * 1.01;
        });
    }
    // Where a solid part is on the stage, in pixels: a sphere as its circle,
    // anything else as the box round its corners. Null when it is not wholly
    // in front of the camera.
    var corner = new T.Vector3();
    function screenRect(target, W, H) {
        var r = { l: Infinity, r: -Infinity, t: Infinity, b: -Infinity }, ok = true;
        function put(v) {
            v.project(camera);
            if (v.z > 1 || v.z < -1) { ok = false; return; }
            var x = (v.x + 1) / 2 * W, y = (1 - v.y) / 2 * H;
            r.l = Math.min(r.l, x); r.r = Math.max(r.r, x); r.t = Math.min(r.t, y); r.b = Math.max(r.b, y);
        }
        target.updateWorldMatrix(true, true);
        if (target.isMesh && target.geometry && isBall(target.geometry)) {
            var g = target.geometry;
            if (!g.boundingSphere) g.computeBoundingSphere();
            var c = g.boundingSphere.center.clone().applyMatrix4(target.matrixWorld);
            var s = new T.Vector3(); target.getWorldScale(s);
            var rad = g.boundingSphere.radius * Math.max(s.x, s.y, s.z);
            var depth = -c.clone().applyMatrix4(camera.matrixWorldInverse).z;
            if (depth <= 1e-6) return null;
            var px = rad * H / (2 * Math.tan(T.MathUtils.degToRad(camera.fov) / 2) * depth);
            put(c);
            if (!ok) return null;
            return { l: r.l - px, r: r.r + px, t: r.t - px, b: r.b + px };
        }
        target.traverse(function (m) {
            if (!m.isMesh || !m.geometry || !visibleUp(m)) return;
            if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
            var bb = m.geometry.boundingBox;
            for (var i = 0; i < 8; i++) {
                corner.set(i & 1 ? bb.max.x : bb.min.x, i & 2 ? bb.max.y : bb.min.y, i & 4 ? bb.max.z : bb.min.z).applyMatrix4(m.matrixWorld);
                put(corner);
            }
        });
        return ok && isFinite(r.l) ? r : null;
    }
    // How far into its own part a label's point lies (a sphere's centre is a
    // radius in): a hit closer than that is the part itself or what it holds.
    function depthIn(target) {
        if (!target || !target.isObject3D) return 0;
        var sph = new T.Box3().setFromObject(target).getBoundingSphere(new T.Sphere());
        return isFinite(sph.radius) ? sph.radius : 0;
    }
    function layoutLabels() {
        if (useKey()) return;
        var W = stageEl.clientWidth, H = stageEl.clientHeight;
        var boxes = [];
        // Which labels are behind something: every fourth frame while the
        // clock runs, every frame else (a turned structure draws no frame after
        // its last move, so that one must be right).
        var occlude = frameNo % 4 === 0 || !(playing && frames.length);
        var meshes = occlude ? solids() : null;
        var mid = fit.center.clone().project(camera);
        var midX = (mid.x + 1) / 2 * W;
        var items = [];
        labels.forEach(function (l) {
            var p = anchorOf(l);
            var q = p.clone().project(camera);
            var x = (q.x + 1) / 2 * W, y = (1 - q.y) / 2 * H;
            var off = q.z > 1 || q.z < -1 || !l.shown || l.fade <= 0.01 || !isFinite(x) || !isFinite(y)
                || x < -4 || x > W + 4 || y < -4 || y > H + 4 || (l.target && l.target.isObject3D && !visibleUp(l.target));
            l.el.style.display = off ? 'none' : '';
            if (off) return;
            if (!l.w) { l.w = l.el.offsetWidth; l.h = l.el.offsetHeight; }
            if (occlude) {
                var dir = p.clone().sub(camera.position);
                var dist = dir.length();
                raycaster.set(camera.position, dir.normalize());
                raycaster.far = dist;
                var own = l.target && l.target.isObject3D ? l.target : null;
                var inside = l.beside ? depthIn(own) : 0;
                var hits = raycaster.intersectObjects(meshes, false).filter(function (h) { return !own || (h.object !== own && !isInside(h.object, own)); });
                // A point inside a solid part (a trench's floor inside the
                // slab, a ridge inside the roof) is where the name is, not
                // behind: the ray crosses that part's skin an odd number of
                // times before it gets there.
                if (hits.length && !own) hits = hits.filter(function (h) { return !holds(h.object, p); });
                l.behind = hits.length > 0 && hits[0].distance < dist - inside - fit.r * 0.02;
            }
            var rect = l.beside ? screenRect(l.target, W, H) : null;
            items.push({ l: l, x: x, y: y, rect: rect && rect.r - rect.l < W * 0.4 ? rect : null });
        });
        // Each label goes where its words cover the least: of the other named
        // parts and the words already placed and the stage's own hint (words
        // on a named part read as its name, so a part costs as much as
        // words), far more of the dots and lines, and stay on the stage.
        // Beside a part: first the side away from the scene's middle, then
        // the other side, then above, then below. On a point: the words start at it, end at it, or
        // stand just above or below it. Where those are taken (a crowd of
        // points on a phone) the words stand a little way off with a line
        // back, the line's length costing like covering a part, and never
        // crossing other words or lines: piled under the scene, moved words
        // read as a list and their lines as parts of the drawing.
        var gap = 7;
        if (!hintBoxes) {
            hintBoxes = [];
            ['s3-turn', 's3-playmotion'].forEach(function (id) {
                var e = document.getElementById(id);
                if (!e || !e.offsetWidth) return;
                // Where it stands on the stage, the labels' own origin.
                var r = e.getBoundingClientRect(), s = stageEl.getBoundingClientRect();
                hintBoxes.push({ l: r.left - s.left - 4, t: r.top - s.top - 4, r: r.right - s.left + 4, b: r.bottom - s.top + 4 });
            });
        }
        function overlap(bx, by, w, h, l, r, t, b) {
            var ix = Math.min(bx + w, r) - Math.max(bx, l), iy = Math.min(by + h, b) - Math.max(by, t);
            return ix > 0 && iy > 0 ? ix * iy : 0;
        }
        function covered(bx, by, w, h, self) {
            // Off the stage is never a place for words.
            if (bx < 2 || bx + w > W - 2 || by < 2 || by + h > H - 2) return Infinity;
            var a = 0;
            items.forEach(function (o) {
                if (o === self) return;
                if (o.rect) a += overlap(bx, by, w, h, o.rect.l, o.rect.r, o.rect.t, o.rect.b) * 4;
                // A point's dot sits where it is whatever its words do.
                else a += overlap(bx, by, w, h, o.x - 6, o.x + 6, o.y - 6, o.y + 6) * 30;
            });
            boxes.forEach(function (o) {
                a += overlap(bx, by, w, h, o.x, o.x + o.l.w, o.y, o.y + o.l.h) * 4;
                a += overlap(bx, by, w, h, o.ax - 6, o.ax + 6, o.ay - 6, o.ay + 6) * 30;
            });
            hintBoxes.forEach(function (o) { a += overlap(bx, by, w, h, o.l, o.r, o.t, o.b) * 4; });
            return a;
        }
        // The line from a point to the nearest edge of its words, or null when
        // the words sit on it.
        function leadOf(bx, by, w, h, ax, ay) {
            var ex = Math.max(bx, Math.min(bx + w, ax)), ey = Math.max(by, Math.min(by + h, ay));
            return Math.hypot(ex - ax, ey - ay) > 4 ? [ax, ay, ex, ey] : null;
        }
        function through(s, l, t, r, b) {
            for (var k = 1; k < 8; k++) {
                var px = s[0] + (s[2] - s[0]) * k / 8, py = s[1] + (s[3] - s[1]) * k / 8;
                if (px > l && px < r && py > t && py < b) return true;
            }
            return false;
        }
        function cross(a, b) {
            function side(x1, y1, x2, y2, x, y) { return (x2 - x1) * (y - y1) - (y2 - y1) * (x - x1); }
            return side(a[0], a[1], a[2], a[3], b[0], b[1]) * side(a[0], a[1], a[2], a[3], b[2], b[3]) < 0
                && side(b[0], b[1], b[2], b[3], a[0], a[1]) * side(b[0], b[1], b[2], b[3], a[2], a[3]) < 0;
        }
        // Whether a line back runs over a named part that does not hold its
        // point: "June" slid under the Sun, its line across it, and stood
        // beside December's Earth.
        function overPart(s, self) {
            return items.some(function (o) {
                var r = o.rect;
                return !!r && o !== self && !(s[0] >= r.l && s[0] <= r.r && s[1] >= r.t && s[1] <= r.b) && through(s, r.l, r.t, r.r, r.b);
            });
        }
        // Whether words with a line back stand against another label's dot,
        // nearer to it than to their own: "Plate boundary" beside the dot of
        // the oceanic plate read as that plate's name. A new place keeps 20 px
        // off; the first pass keeps a place already held until 12, or words hop
        // as a part passes.
        function misread(bx, by, w, h, seg, ox, oy, near) {
            if (!seg) return false;
            var d = Math.hypot(Math.max(bx - ox, 0, ox - bx - w), Math.max(by - oy, 0, oy - by - h));
            return d < (near || 20) && d < Math.hypot(seg[2] - seg[0], seg[3] - seg[1]);
        }
        function scoreOf(c, w, h, it) {
            var s = covered(c.bx, c.by, w, h, it);
            if (s === Infinity) return s;
            c.seg = leadOf(c.bx, c.by, w, h, c.ax, c.ay);
            if (c.seg) s += 40 + Math.hypot(c.seg[2] - c.seg[0], c.seg[3] - c.seg[1]) * 12;
            boxes.forEach(function (o) {
                if (c.seg && through(c.seg, o.x - 2, o.y - 2, o.x + o.l.w + 2, o.y + o.l.h + 2)) s += 1500;
                if (o.seg && through(o.seg, c.bx - 2, c.by - 2, c.bx + w + 2, c.by + h + 2)) s += 1500;
                if (c.seg && o.seg && cross(c.seg, o.seg)) s += 1500;
            });
            if (c.seg && overPart(c.seg, it)) s += 1500;
            var near = c.key === it.l.place ? 12 : 20;
            if (items.some(function (o) { return o !== it && !o.rect && misread(c.bx, c.by, w, h, c.seg, o.x, o.y, near); })
                || boxes.some(function (o) { return misread(c.bx, c.by, w, h, c.seg, o.ax, o.ay, near); })) s += 1500;
            // Its dot against words already placed is a charge of its own: a
            // point's dot is the same for every place its words could take.
            if (boxes.some(function (o) { return misread(o.x, o.y, o.l.w, o.l.h, o.seg, c.ax, c.ay, it.rect ? near : 20); })) s += 1500;
            return s;
        }
        // The solid part a reader sees at a pixel, if any.
        function partAt(x, y) {
            if (x < 0 || y < 0 || x > W || y > H) return null;
            raycaster.setFromCamera(new T.Vector2(x / W * 2 - 1, 1 - y / H * 2), camera);
            raycaster.far = Infinity;
            var hit = raycaster.intersectObjects(meshes, false)[0];
            return hit ? hit.object : null;
        }
        // A dot beside its part that lands on ANOTHER part names that one:
        // "Golgi apparatus" stood on a mitochondrion behind the stack. There
        // it moves onto its own part, where the part is seen, with a line to
        // the words. Not in a scene that moves, where it would hop as parts pass.
        function ownDot(it, c) {
            var own = it.l.target;
            function mine(o) { return o === own || isInside(o, own); }
            var there = partAt(c.ax, c.ay);
            if (!there || mine(there)) return null;
            for (var k = 1; k <= 16; k++) {
                var x = c.ax + (it.x - c.ax) * k / 16, y = c.ay + (it.y - c.ay) * k / 16, o = partAt(x, y);
                if (o && mine(o)) {
                    // A little further in, so the whole dot is on it.
                    var d = Math.hypot(it.x - x, it.y - y), s = d > 0 ? Math.min(1, 5 / d) : 0;
                    var x2 = x + (it.x - x) * s, y2 = y + (it.y - y) * s, deep = partAt(x2, y2);
                    return deep && mine(deep) ? [x2, y2] : [x, y];
                }
            }
            return null;
        }
        var RING = [[1, 0], [-1, 0], [0, -1], [0, 1], [0.7, -0.7], [-0.7, -0.7], [0.7, 0.7], [-0.7, 0.7]];
        items.forEach(function (it, n) {
            var l = it.l, w = l.w, h = l.h, rect = it.rect, best = null, tries;
            var pins = !!rect && !!meshes && !frames.length, pin = null;
            if (pins) {
                // Where even its first place would put the dot on another
                // part, the dot goes on its own and the words start there.
                pin = ownDot(it, { ax: it.x >= midX ? rect.r + gap : rect.l - gap, ay: it.y });
                if (pin) { it.x = pin[0]; it.y = pin[1]; }
            }
            if (rect && !pin) {
                var yIn = Math.max(rect.t + Math.min(6, (rect.b - rect.t) / 2), Math.min(rect.b - Math.min(6, (rect.b - rect.t) / 2), it.y));
                var xIn = Math.max(rect.l, Math.min(rect.r, it.x));
                // The dot stands just clear of the edge: on it, its ring would
                // bite a notch out of the part.
                var right = { key: 'r', ax: rect.r + gap, ay: yIn, left: false }, leftSide = { key: 'l', ax: rect.l - gap, ay: yIn, left: true };
                tries = (it.x >= midX ? [right, leftSide] : [leftSide, right]).concat([
                    { key: 'u', ax: xIn, ay: rect.t - 4 - h / 2, left: false },
                    { key: 'd', ax: xIn, ay: rect.b + 4 + h / 2, left: false },
                ]);
                tries.forEach(function (c) { c.bx = c.left ? c.ax - w + 5 : c.ax - 5; c.by = c.ay - h / 2; });
                [16, 32].forEach(function (r) {
                    tries.slice(0, 4).forEach(function (c) {
                        var dx = c.key === 'r' ? r : c.key === 'l' ? -r : 0, dy = c.key === 'u' ? -r : c.key === 'd' ? r : 0;
                        tries.push({ key: c.key + r, ax: c.ax, ay: c.ay, left: c.left, bx: c.bx + dx, by: c.by + dy });
                    });
                });
                // Above and below, the words may also end at the dot: near the
                // stage's right edge, words starting there run off it, and the
                // only place left was across the next part.
                tries.push({ key: 'uL', ax: xIn, ay: rect.t - 4 - h / 2, left: true, bx: xIn - w + 5, by: rect.t - 4 - h },
                    { key: 'dL', ax: xIn, ay: rect.b + 4 + h / 2, left: true, bx: xIn - w + 5, by: rect.b + 4 });
            } else {
                // Away from the scene's middle first: words running back over it
                // lay across a helix with the stage empty beside them.
                var lf = it.x < midX;
                var start = { key: 's', left: false, bx: it.x - 5 }, end = { key: 'e', left: true, bx: it.x - w + 5 };
                tries = (lf ? [end, start] : [start, end]).concat([
                    { key: 'u', left: false, bx: it.x - 12, by: it.y - 8 - h },
                    { key: 'd', left: false, bx: it.x - 12, by: it.y + 8 },
                ]);
                [16, 30, 46].forEach(function (r) {
                    RING.forEach(function (d, k) {
                        var px = it.x + d[0] * r, py = it.y + d[1] * r;
                        tries.push({
                            key: 'o' + k + '-' + r, left: d[0] < -0.3,
                            bx: d[0] > 0.3 ? px : d[0] < -0.3 ? px - w : px - w / 2,
                            by: d[1] > 0.3 ? py : d[1] < -0.3 ? py - h : py - h / 2,
                        });
                    });
                });
                tries.forEach(function (c) { c.ax = it.x; c.ay = it.y; if (c.by == null) c.by = it.y - h / 2; });
            }
            var kept = null;
            tries.forEach(function (c, k) {
                c.score = scoreOf(c, w, h, it) + k;
                if (c.score < Infinity && (!best || c.score < best.score)) best = c;
                if (c.key === l.place && c.score < Infinity) kept = c;
            });
            // A label on a moving part keeps its side until another is
            // clearly better: words hopping sides each frame read as a flicker.
            if (kept && best && kept.score <= best.score + w * h * 0.3) best = kept;
            l.place = best ? best.key : null;
            if (!best) {
                var lf2 = it.x > W * 0.62;
                best = { ax: it.x, ay: it.y, left: lf2, bx: lf2 ? it.x - w + 5 : it.x - 5, by: it.y - h / 2 };
            }
            var bx = Math.max(2, Math.min(W - w - 2, best.bx));
            var onPart = pin || (pins ? ownDot(it, best) : null);
            if (onPart) { best.ax = onPart[0]; best.ay = onPart[1]; }
            // On its part a dot in the part's own colour would vanish.
            l.dot.style.background = onPart ? P.fg : l.tint;
            boxes.push({ l: l, x: bx, y: best.by, ax: best.ax, ay: best.ay, left: best.left, n: n, seg: leadOf(bx, best.by, w, h, best.ax, best.ay) });
        });
        // What placement could not keep apart is settled here. From the top
        // down, a label whose words cover a settled label's words, or any
        // other label's dot (drawn over every word, a dot takes a letter),
        // moves up or down to the nearest place clear of both, the side
        // nearer its own point on a tie, never off the stage. A place off
        // the other named parts wins over a nearer one on them, up to three
        // label heights further: the nearest place put "Moon" on the Earth.
        // Each label moves once: rules that pushed words down, then off a
        // dot, then apart again slid one name past dot after dot and left
        // another dot on the first letter of a name.
        function clash(b, y, settled) {
            for (var j = 0; j < settled; j++) {
                var a = boxes[j];
                if (a.x < b.x + b.l.w && b.x < a.x + a.l.w && a.y < y + b.l.h + 2 && y < a.y + a.l.h + 2) return true;
            }
            for (var k = 0; k < boxes.length; k++) {
                var d = boxes[k];
                if (d !== b && d.ax > b.x - 6 && d.ax < b.x + b.l.w + 6 && d.ay > y - 6 && d.ay < y + b.l.h + 6) return true;
            }
            // Nor onto the stage's own hint or Play button.
            for (var q = 0; q < hintBoxes.length; q++) {
                var o = hintBoxes[q];
                if (b.x < o.r && o.l < b.x + b.l.w && y < o.b && o.t < y + b.l.h) return true;
            }
            return false;
        }
        // How much of the other named parts words at height y cover, as pixel
        // rows of the words' width; a part holding the label's own point is its own.
        function onParts(b, y) {
            var a = 0;
            items.forEach(function (o, k) {
                var r = o.rect;
                if (!r || k === b.n || (b.ax >= r.l && b.ax <= r.r && b.ay >= r.t && b.ay <= r.b)) return;
                a += overlap(b.x, y, b.l.w, b.l.h, r.l, r.r, r.t, r.b);
            });
            return a / b.l.w;
        }
        function leadOver(b, y) {
            var s = leadOf(b.x, y, b.l.w, b.l.h, b.ax, b.ay);
            return !!s && overPart(s, items[b.n]);
        }
        function byOther(b, y) {
            var s = leadOf(b.x, y, b.l.w, b.l.h, b.ax, b.ay);
            return boxes.some(function (o) { return o !== b && misread(b.x, y, b.l.w, b.l.h, s, o.ax, o.ay); });
        }
        boxes.sort(function (a, b) { return a.y - b.y; });
        boxes.forEach(function (b, i) {
            b.y = Math.max(2, Math.min(H - b.l.h - 2, b.y));
            if (!clash(b, b.y, i)) return;
            var best = null, reach = H;
            for (var s = 1; s < reach; s++) {
                [b.y + s, b.y - s].forEach(function (y) {
                    if (y < 2 || y + b.l.h > H - 2 || clash(b, y, i)) return;
                    // Two pixel rows of words on a part already cost three label
                    // heights: at three a row, 6 px down onto the Earth beat 28 px up.
                    // A line across a part costs as much as words on one, and
                    // so does a place against another label's dot.
                    var cost = s + (Math.min(1, onParts(b, y) / 2) + (leadOver(b, y) ? 1 : 0) + (byOther(b, y) ? 1 : 0)) * b.l.h * 3 + Math.abs(y + b.l.h / 2 - b.ay) * 0.01;
                    if (!best || cost < best.cost) best = { y: y, cost: cost };
                    // No place further off than the best one costs can beat it.
                    reach = Math.min(reach, best.cost + 1);
                });
            }
            if (best) b.y = best.y;
        });
        boxes.forEach(function (b) {
            var y = Math.max(2, Math.min(H - b.l.h - 2, b.y));
            b.l.el.style.transform = 'translate(' + Math.round(b.x) + 'px,' + Math.round(y) + 'px)';
            b.l.el.classList.toggle('s3-left', b.left);
            b.l.el.style.opacity = String((b.l.behind ? 0.45 : 1) * Math.max(0, Math.min(1, b.l.fade)));
            // The dot stays on the point it names even when the words had to move.
            b.l.dot.style.transform = 'translate(' + Math.round(b.ax - b.x - (b.left ? b.l.w - 5 : 5)) + 'px,' + Math.round(b.ay - y - b.l.h / 2) + 'px)';
            // Words moved off their dot get a line to it, from the dot to the
            // nearest edge of the words.
            var cx = b.ax - b.x, cy = b.ay - y;
            var ex = Math.max(0, Math.min(b.l.w, cx)), ey = Math.max(0, Math.min(b.l.h, cy));
            var len = Math.hypot(ex - cx, ey - cy);
            if (len > 4) {
                b.l.lead.style.display = 'block';
                b.l.lead.style.width = Math.round(len) + 'px';
                b.l.lead.style.transform = 'translate(' + cx.toFixed(1) + 'px,' + cy.toFixed(1) + 'px) rotate(' + Math.atan2(ey - cy, ex - cx).toFixed(3) + 'rad)';
            } else b.l.lead.style.display = 'none';
        });
    }
    function visibleUp(o) { for (var x = o; x; x = x.parent) if (!x.visible) return false; return true; }
    function draw() {
        renderer.render(scene, camera);
        layoutLabels();
        frameNo++;
        dirty = false;
    }
    // The stage's height follows its width: taller than wide on a phone is
    // too tall to scroll past, so a narrow stage is nearly square and a wide
    // one a landscape picture, both within what a card holds. A wide, flat
    // model shortens it (squat(), below), never under 180 px.
    var shortBy = 1, squatK = 1;
    function size() {
        var w = Math.max(1, stageEl.clientWidth);
        var full = w < 560 ? Math.max(240, Math.min(380, w * 0.85)) : Math.max(260, Math.min(460, w * 0.6));
        var h = CFG.thumb ? Math.max(80, Math.round(CFG.thumb) - 8)
            : Math.round(shortBy < 1 ? Math.max(Math.min(180, full), full * shortBy) : full);
        squatK = CFG.thumb ? 1 : Math.min(1, h / full);
        if ((w < 420) !== narrow) { narrow = w < 420; labels.forEach(setWords); dirty = true; }
        if (stageEl.style.height !== h + 'px') stageEl.style.height = h + 'px';
        if (canvas.width === Math.round(w * renderer.getPixelRatio()) && canvas.height === Math.round(h * renderer.getPixelRatio())) return;
        renderer.setSize(w, h, false);
        canvas.style.width = w + 'px';
        canvas.style.height = h + 'px';
        camera.aspect = w / h;
        // A view mid-tween would end at its pose for the old size: land it now, refitted.
        if (current >= 0 && viewList[current]) {
            if (tween) goTo(current, true);
            else { var to = poseOf(viewList[current]); cam.dist = to.dist; cam.target.copy(to.target); }
        }
        place();
        dirty = true;
    }
    var awake = false;
    function wake() { if (!awake) { awake = true; requestAnimationFrame(tick); } }
    function tick(now) {
        awake = false;
        // Only a clock that drives something draws every frame: a structure
        // to turn draws when it is turned, resized or tweened, and is idle else.
        if (playing && frames.length) {
            if (lastReal) t += Math.min(0.1, (now - lastReal) / 1000);
            lastReal = now;
            try { at(t); } catch (e) { window.__s3fail(e && e.message ? e.message : e); return; }
            dirty = true;
        } else lastReal = 0;
        if (tween) {
            var k = api.ease((performance.now() - tween.t0) / tween.ms);
            cam.yaw = api.lerp(tween.from.yaw, tween.to.yaw, k);
            cam.pitch = api.lerp(tween.from.pitch, tween.to.pitch, k);
            cam.dist = api.lerp(tween.from.dist, tween.to.dist, k);
            cam.target.copy(tween.from.target).lerp(tween.to.target, k);
            place();
            if (k >= 1) tween = null;
        }
        if (dirty) draw();
        if ((playing && frames.length) || tween) wake();
    }

    /* ── the reader's controls: one button per viewpoint ── */
    function buildViews() {
        viewsEl.innerHTML = '';
        if (viewList.length < 2 || CFG.thumb) { viewsEl.hidden = true; return; }
        viewsEl.hidden = false;
        viewsEl.setAttribute('aria-label', WORDS.views || 'Viewpoints');
        viewList.forEach(function (v, i) {
            var b = document.createElement('button');
            b.type = 'button';
            b.dir = 'auto';
            b.textContent = v.name;
            b.addEventListener('click', function () { goTo(i); turned(); active(); });
            viewsEl.appendChild(b);
        });
        markView();
    }

    /* ── checks the hidden probe makes, so a broken drawing goes back to be fixed ── */
    // Every shape on the stage, the toolkit's and those the drawing made with
    // THREE and put in with scene.add, each once (a shape in a group is
    // reached from the group); the lights and the camera hold none.
    // A shape hung under a light (a glowing Sun) is still a shape. Three's
    // scaffolding (a grid, axes, a box drawn round something) is not part of
    // the model: framed, a 40-unit grid shrank a 2-unit model to a dot. Its
    // arrow is a shape like any other.
    var SCAFFOLD = /^(GridHelper|PolarGridHelper|AxesHelper|BoxHelper|Box3Helper|PlaneHelper|CameraHelper|SkeletonHelper|\w+LightHelper)$/;
    function eachShape(fn) {
        var seen = new Set();
        (function walk(list) {
            list.forEach(function (x) {
                if (x === camera || SCAFFOLD.test(x.type)) return;
                if ((x.isMesh || x.isLine) && !seen.has(x)) { seen.add(x); fn(x); }
                walk(x.children);
            });
        })(scene.children);
    }
    // A shape's own outline, for a drawing that moves by rewriting it (a wave's
    // line set from points each frame) rather than by moving it.
    // three.js keeps a geometry's box from when it was first asked for:
    // measured again once its points are rewritten (a new list, or the same
    // list marked changed).
    function freshBox(g) {
        var pa = g && g.attributes && g.attributes.position;
        if (!pa) return null;
        if (!g.boundingBox || g.userData.s3pts !== pa || g.userData.s3ver !== pa.version) {
            g.computeBoundingBox();
            g.userData.s3pts = pa; g.userData.s3ver = pa.version;
        }
        return g.boundingBox;
    }
    // Its box, then up to 16 of its own points spread along it: a travelling
    // wave keeps its box while every point of it moves.
    // Only the points it draws (a line revealed by its draw range keeps last
    // moment's points past the end), in the scene's units, as the gap is
    // read against the scene's size.
    function outlineOf(x) {
        var g = x.geometry, b = freshBox(g);
        if (!b) return null;
        var k0 = x.matrixWorld.getMaxScaleOnAxis();
        // A draw range counts indices where the shape has them (a tube), points where it does not.
        var pa = g.attributes.position, ix = g.index, all = ix ? ix.count : pa.count, dr = g.drawRange || { start: 0, count: Infinity };
        var lo = Math.max(0, dr.start), n = Math.max(0, Math.min(all, lo + dr.count) - lo), k = Math.min(16, n), v = new T.Vector3();
        // The box spans the whole buffer, undrawn points too: kept only when all of it is drawn.
        var out = n === all ? [b.min.x * k0, b.min.y * k0, b.min.z * k0, b.max.x * k0, b.max.y * k0, b.max.z * k0] : [0, 0, 0, 0, 0, 0];
        out.push(lo, n);
        for (var i = 0; i < k; i++) {
            var j = lo + (k > 1 ? Math.round(i * (n - 1) / (k - 1)) : 0);
            v.fromBufferAttribute(pa, ix ? ix.getX(j) : j).multiplyScalar(k0);
            out.push(v.x, v.y, v.z);
        }
        return out;
    }
    function outlineGap(a, b) {
        if (!a || !b) return 0;
        // A shape that gained or lost points has changed.
        if (a.length !== b.length) return 1e6;
        var d = 0;
        for (var i = 0; i < a.length; i++) {
            var e = Math.abs(a[i] - b[i]);
            // A point that is not a number must not hide every other change
            // (Math.max with NaN is NaN); one that turns into one has changed.
            if (isFinite(e)) d = Math.max(d, e);
            else if (isFinite(a[i]) !== isFinite(b[i])) d = Math.max(d, 1e6);
        }
        return d;
    }
    function sample(time) {
        at(time);
        scene.updateMatrixWorld(true);
        var out = [];
        eachShape(function (x) {
            var p = new T.Vector3(), q = new T.Quaternion(), s = new T.Vector3();
            x.matrixWorld.decompose(p, q, s);
            var ms = Array.isArray(x.material) ? x.material : [x.material];
            out.push({ p: p, q: q, s: s, v: visibleUp(x), m: !!x.isMesh, b: outlineOf(x), o: ms.reduce(function (a, m) { return a + (m ? m.opacity : 1); }, 0),
                // Each channel apart: red (1,0,0) turning blue (0,0,1) has the same sum.
                c: ms.reduce(function (a, m) { return m && m.color ? [a[0] + m.color.r, a[1] + m.color.g, a[2] + m.color.b] : a; }, [0, 0, 0]) });
        });
        return out;
    }
    // The scene's box over its clock. A guide line counts only a little past
    // the rest of the scene (a twentieth of its longest side, so a dashed
    // normal on a flat plate keeps its start) and may run off the stage:
    // counted in full, an axis drawn far into space framed its orbit a
    // third of the stage wide. Every named point stays inside, a name at a
    // guide's far end included; names alone make no frame.
    //
    // It also gathers the points the camera frames (fit.pts: x, y, z and a
    // radius, four numbers each): each sphere as itself, every other shape
    // as up to 256 of its own corners, where it is at each sampled moment,
    // and every shown name's point. The eight corners of the box round all
    // of it framed a crystal that turns as the square round its whole
    // sweep, half the stage empty round a crystal a third of its height.
    function bounds(times) {
        var box = new T.Box3(), guide = new T.Box3(), named = new T.Box3();
        var pts = [], guides = [], seen = new Map(), p = new T.Vector3();
        function push(into, x, y, z, r) { if (isFinite(x) && isFinite(y) && isFinite(z)) into.push(x, y, z, r); }
        function cornersOf(x, into) {
            var g = x.geometry;
            if (!g) return;
            // Again where the shape moved, or where its outline was rewritten.
            var pos0 = g.attributes && g.attributes.position, last = seen.get(x);
            if (last && last.m.equals(x.matrixWorld) && last.a === pos0 && last.v === (pos0 && pos0.version)) return;
            seen.set(x, { m: x.matrixWorld.clone(), a: pos0, v: pos0 && pos0.version });
            if (isBall(g)) {
                if (!g.boundingSphere) g.computeBoundingSphere();
                p.copy(g.boundingSphere.center).applyMatrix4(x.matrixWorld);
                push(into, p.x, p.y, p.z, g.boundingSphere.radius * x.matrixWorld.getMaxScaleOnAxis());
                return;
            }
            var pos = g.attributes && g.attributes.position;
            if (!pos || !pos.count) return;
            var step = Math.max(1, Math.floor(pos.count / 256));
            for (var i = 0; i < pos.count; i += step) {
                p.fromBufferAttribute(pos, i).applyMatrix4(x.matrixWorld);
                push(into, p.x, p.y, p.z, 0);
            }
        }
        times.forEach(function (time) {
            if (frames.length) at(time);
            scene.updateMatrixWorld(true);
            eachShape(function (x) {
                if (!visibleUp(x)) return;
                freshBox(x.geometry);
                var b = new T.Box3().setFromObject(x);
                if (!b.isEmpty() && isFinite(b.min.x) && isFinite(b.max.y)) (x.userData.guide ? guide : box).union(b);
                cornersOf(x, x.userData.guide ? guides : pts);
            });
            labels.forEach(function (l) {
                if (l.shown === false || (l.target && l.target.isObject3D && !visibleUp(l.target))) return;
                var a = anchorOf(l);
                if (isFinite(a.x) && isFinite(a.y) && isFinite(a.z)) { named.expandByPoint(a); push(pts, a.x, a.y, a.z, 0); }
            });
        });
        if (box.isEmpty()) {
            fit.pts = guides.concat(pts);
            return guide.isEmpty() ? null : guide;
        }
        box.union(named);
        if (!guide.isEmpty()) {
            var size = box.getSize(new T.Vector3());
            var keep = box.clone().expandByScalar(Math.max(size.x, size.y, size.z) * 0.05);
            guide.intersect(keep);
            if (!guide.isEmpty()) box.union(guide);
            // A guide is two points: the part of it inside that box counts.
            for (var k = 0; k + 7 < guides.length; k += 8) {
                var t0 = 0, t1 = 1, ok = true;
                for (var ax = 0; ax < 3 && ok; ax++) {
                    var a0 = guides[k + ax], d = guides[k + 4 + ax] - a0;
                    var lo = ax === 0 ? keep.min.x : ax === 1 ? keep.min.y : keep.min.z;
                    var hi = ax === 0 ? keep.max.x : ax === 1 ? keep.max.y : keep.max.z;
                    if (Math.abs(d) < 1e-12) { if (a0 < lo || a0 > hi) ok = false; continue; }
                    var u = (lo - a0) / d, w = (hi - a0) / d;
                    t0 = Math.max(t0, Math.min(u, w)); t1 = Math.min(t1, Math.max(u, w));
                    if (t0 > t1) ok = false;
                }
                if (!ok) continue;
                [t0, t1].forEach(function (s) {
                    pts.push(guides[k] + (guides[k + 4] - guides[k]) * s, guides[k + 1] + (guides[k + 5] - guides[k + 1]) * s, guides[k + 2] + (guides[k + 6] - guides[k + 2]) * s, 0);
                });
            }
        }
        fit.pts = pts;
        return box;
    }
    function hueGap(a, b) { return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2])); }
    function checks(times) {
        var meshes = 0;
        scene.traverse(function (o) { if (o.isMesh) meshes++; });
        if (!meshes) report('the scene draws no solid shapes: use sphere(), box(), cylinder(), rod(), tube() and the rest to build what the brief shows.');
        var first = sample(times[0]);
        function finite(s) { return isFinite(s.p.x) && isFinite(s.p.y) && isFinite(s.p.z) && isFinite(s.s.x) && isFinite(s.s.y) && isFinite(s.s.z); }
        if (!first.every(finite)) {
            report('a shape has a position that is not a number (NaN) at the start: check divisions and variables used before they are set.');
        }
        if (frames.length) {
            var moved = 0, span = Math.max(fit.r, 1e-6), words0 = wordChanges;
            var shapes0 = first.length, names0 = labels.length, made0 = made.length;
            for (var i = 1; i < times.length; i++) {
                var next = sample(times[i]);
                for (var j = 0; j < Math.min(first.length, next.length); j++) {
                    var a = first[j], b = next[j];
                    if (!finite(b)) { report('a shape\'s position stops being a number (NaN) at ' + times[i].toFixed(1) + ' s.'); continue; }
                    if (!finite(a)) continue;
                    var shift = a.p.distanceTo(b.p) / span;
                    var turn = 1 - Math.abs(a.q.dot(b.q));
                    var grow = Math.abs(a.s.x - b.s.x) + Math.abs(a.s.y - b.s.y) + Math.abs(a.s.z - b.s.z);
                    var shown = a.v !== b.v || Math.abs(a.o - b.o) > 0.2 || hueGap(a.c, b.c) > 0.15;
                    moved = Math.max(moved, shift, turn * 4, grow, outlineGap(a.b, b.b) / span, shown ? 1 : 0);
                }
            }
            // The same moment twice is the same picture: a scene that adds to
            // its positions each frame (x += v, rotateY(dt)) is elsewhere the
            // second time, and every sampled frame and fit is wrong.
            var again = sample(times[0]);
            for (var g = 0; g < Math.min(first.length, again.length); g++) {
                if (!finite(first[g]) || !finite(again[g])) continue;
                var ds = first[g].s, as = again[g].s;
                if (first[g].v !== again[g].v || Math.abs(first[g].o - again[g].o) > 1e-3 || hueGap(first[g].c, again[g].c) > 1e-3
                    || first[g].p.distanceTo(again[g].p) / span > 1e-4 || 1 - Math.abs(first[g].q.dot(again[g].q)) > 1e-6
                    || Math.abs(ds.x - as.x) + Math.abs(ds.y - as.y) + Math.abs(ds.z - as.z) > 1e-4
                    || outlineGap(first[g].b, again[g].b) / span > 1e-4) {
                    report('the scene is somewhere else each time the same moment is drawn, or shows other parts: inside onFrame set every position, angle, visibility, fade and colour from t alone (x = 2 * Math.cos(t)), never by adding to it (x += v, rotateY(dt)).');
                    break;
                }
            }
            // The whole model turning by itself: at one moment most of its
            // shapes have turned by the same rotation AND stand where that
            // rotation carries them, as one rigid body. The reader turns it;
            // a crystal that spins also has to be framed round its whole
            // sweep, small. Needles or gears that each turn where they
            // stand keep their places, so they are not counted.
            var solid = first.filter(function (s) { return s.v && s.m; }).length;
            var angleOf = function (q) { return 2 * Math.acos(Math.min(1, Math.abs(q.w))); };
            var spun = false;
            for (var w = 1; w < times.length && solid >= 4 && !spun; w++) {
                var then = sample(times[w]), turns = [];
                for (var u = 0; u < Math.min(first.length, then.length); u++) {
                    if (!first[u].v || !first[u].m || !finite(first[u]) || !finite(then[u])) continue;
                    turns.push({ d: then[u].q.clone().multiply(first[u].q.clone().invert()), p0: first[u].p, p1: then[u].p });
                }
                for (var c = 0; c < turns.length && c < 12 && !spun; c++) {
                    var R = turns[c].d;
                    if (angleOf(R) <= 0.44) continue;
                    var together = 0, rel = new T.Vector3();
                    for (var k = 0; k < turns.length; k++) {
                        if (angleOf(turns[k].d.clone().multiply(R.clone().invert())) > 0.2) continue;
                        rel.subVectors(turns[k].p0, turns[c].p0).applyQuaternion(R).add(turns[c].p1);
                        if (rel.distanceTo(turns[k].p1) <= span * 0.05) together++;
                    }
                    spun = together >= solid * 0.75;
                }
                if (spun) {
                    report('the whole model turns by itself (most of its shapes turn together over the loop): never spin the whole scene, the reader turns it by hand; move only the part the brief says moves.');
                    break;
                }
            }
            if (moved < 0.04 && wordChanges === words0) report('onFrame() is set but nothing visibly changes: over the loop no shape moves more than a few hundredths of the scene. Make the motion the brief describes big enough to see, set from t.');
            // Shapes or names made inside onFrame pile up a new copy every
            // frame, until the page stalls.
            // made[] counts a shape made and then taken off the stage again too.
            if (sample(times[0]).length > shapes0 || labels.length > names0 || made.length > made0) report('onFrame() makes new shapes or names each time it runs: make every shape and label() once, outside onFrame, and inside it only set their positions, angles, visibility, fades and colours.');
        }
    }
    function blank() {
        var gl = renderer.getContext();
        draw();
        var w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
        var px = new Uint8Array(w * h * 4);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
        var lit = 0, n = 0;
        for (var p = 3; p < px.length; p += 64) { n++; if (px[p] > 8) lit++; }
        if (lit < n * 0.003) report('the scene draws nothing visible from its first view: build the shapes around the origin and give them sizes of about 0.2 to 5 units.');
    }
    // A model that is a wide, flat strip from its first view gets a shorter
    // stage, so it does not sit in an empty band of stage above and below.
    // A part that flies in from far off and another that leaves far the
    // other way make the camera frame the flight (an SN2 reaction: HO- and
    // Br- 13 units apart round a molecule 2 units tall stood a quarter of a
    // 640 stage high, a sixth of a phone's). Sending it back instead would
    // leave an error card where the second drawing is a strip too.
    // Only a WIDE strip: a helix or a tower is tall and narrow by nature, and
    // on the bench every other scene stands at least 0.6 of its width high.
    function squat() {
        if (CFG.thumb) return;
        var s = spread();
        if (!s || s.fh >= 0.6 * s.fw) return;
        // The stage keeps its width, which binds the fit, so the model keeps
        // its size and the band round it goes: at most to 0.55 of the height.
        shortBy = Math.max(0.55, s.fh / (0.6 * s.fw));
        size();
    }
    // From the camera where it stands, the share of the stage's width and
    // height the points it frames cover (the whole loop, every name).
    function spread() {
        var P = fit.pts || [];
        if (P.length < 8) return null;
        camera.updateMatrixWorld(true);
        var right = new T.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
        var up = new T.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
        var q = new T.Vector3(), x0 = 1, x1 = -1, y0 = 1, y1 = -1;
        for (var i = 0; i < P.length; i += 4) {
            for (var k = 0; k < 5; k++) {
                var r = k === 0 ? 0 : P[i + 3];
                if (k > 0 && !r) break;
                q.set(P[i], P[i + 1], P[i + 2]);
                if (k === 1) q.addScaledVector(right, r); else if (k === 2) q.addScaledVector(right, -r);
                else if (k === 3) q.addScaledVector(up, r); else if (k === 4) q.addScaledVector(up, -r);
                q.project(camera);
                if (!isFinite(q.x) || !isFinite(q.y) || q.z > 1) continue;
                x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y);
            }
        }
        if (x1 < x0 || y1 < y0) return null;
        return { fw: Math.min(1, (x1 - x0) / 2), fh: Math.min(1, (y1 - y0) / 2) };
    }
    // The held picture: the sampled moment with the most of the scene showing
    // (a scene that builds itself up is held built, not empty), earliest on a tie.
    function poster(times) {
        if (!frames.length) return 0;
        var best = times[0], most = -1;
        times.forEach(function (time) {
            at(time);
            var n = 0;
            scene.traverse(function (o) {
                if (!(o.isMesh || o.isLine) || !visibleUp(o)) return;
                var m = Array.isArray(o.material) ? o.material[0] : o.material;
                n += m ? Math.min(1, m.opacity) : 1;
            });
            labels.forEach(function (l) { if (l.shown && l.fade > 0.5) n += 0.5; });
            if (n > most + 1e-6) { most = n; best = time; }
        });
        return best;
    }

    /* ── start, after the drawing's own code has run ── */
    window.__s3start = function () {
        try {
            shade(scene);
            size();
            var times = loopLen
                ? [0, loopLen * 0.2, loopLen * 0.4, loopLen * 0.6, loopLen * 0.8]
                : frames.length ? [0, 1.5, 3, 4.5, 6, 8] : [0];
            // Moments between those: a part swinging once a second is back
            // where it began at every whole second, so the even moments alone
            // would read it as still and frame it only where it starts.
            var between = loopLen ? [loopLen * 0.07, loopLen * 0.53] : frames.length ? [0.35, 2.2] : [];
            // The frame is fitted round a finer sweep still: a swing's peak
            // falls between any few moments (sin peaks at a quarter second),
            // and a part framed only where it was sampled runs off the stage
            // there. A moment every 1/12 s leaves a once-a-second swing at
            // most 3.4% short of its peak (cos 15 degrees), which the fit's 4% spare
            // covers; at most 96 moments, over the loop or the 8 s read.
            var sweep = [], span = loopLen || (frames.length ? 8 : 0), k;
            var count = Math.min(96, Math.ceil(span * 12));
            for (k = 0; k < count; k++) sweep.push(span * k / count);
            var box = bounds(times.concat(between, sweep));
            if (box) {
                var sph = box.getBoundingSphere(new T.Sphere());
                fit.center.copy(sph.center);
                // The radius round what is drawn, not round its box's corners.
                var far = 0, P = fit.pts || [];
                for (var i = 0; i < P.length; i += 4) {
                    far = Math.max(far, Math.hypot(P[i] - sph.center.x, P[i + 1] - sph.center.y, P[i + 2] - sph.center.z) + P[i + 3]);
                }
                fit.r = Math.max(P.length ? Math.min(far, sph.radius) : sph.radius, 1e-3);
                fit.box = box;
            }
            labels.forEach(function (l) { if (l.beside) fit.room = Math.max(fit.room, l.el.offsetWidth + 8); });
            if (!viewList.length) viewList = [{ name: WORDS.overview || 'Overview', from: [1, 0.6, 1], look: null, zoom: 1 }];
            // The framing and the motion check see the moments between; the
            // held picture keeps the even ones.
            if (CFG.validate) checks(times.concat(between));
            // Held, it shows its fullest moment; played, it starts at its
            // start, so a scene that builds itself up is seen building.
            // (The hidden probe judges the fullest moment: a build-up is empty at 0.)
            t = playing && !CFG.validate ? 0 : poster(times);
            fromStart = !playing;
            at(t);
            buildViews();
            goTo(0, true);
            squat();
            if (CFG.validate) blank();
            if (CFG.validate && problems.length) { window.__s3fail(problems.join(' ')); return; }
            if (!labels.length) labelsEl.hidden = true;
            // A thumbnail (the settings gallery) is a picture of a scene: no
            // words round it, no buttons, nothing to turn.
            if (CFG.thumb) viewsEl.hidden = true;
            if (!CFG.validate && !CFG.thumb) {
                hint = document.createElement('div');
                hint.id = 's3-turn';
                hint.textContent = window.matchMedia && window.matchMedia('(hover: none)').matches ? WORDS.turnTouch : WORDS.turnMouse;
                stageEl.appendChild(hint);
                // Reduced motion, where no host Play holds the scene: it waits
                // on its picture with a Play of its own.
                if (!playing && !CFG.heldForHost && frames.length) {
                    var pm = document.createElement('button');
                    pm.type = 'button';
                    pm.id = 's3-playmotion';
                    pm.textContent = WORDS.play || 'Play';
                    pm.addEventListener('click', function () { pm.remove(); hintBoxes = null; window.__s3play(); active(); });
                    stageEl.appendChild(pm);
                }
            }
            started = true;
            draw();
            if (playing && frames.length) wake();
            new ResizeObserver(function () { size(); hintBoxes = null; wake(); }).observe(stageEl);
            window.__s3ready({ views: viewList.map(function (v) { return v.name; }), moves: frames.length > 0, labels: labels.length });
        } catch (e) {
            window.__s3fail(e && e.message ? e.message : e);
        }
    };
    var fromStart = false;
    window.__s3play = function () {
        if (playing) return;
        if (fromStart) { fromStart = false; t = 0; }
        playing = true; lastReal = 0; wake();
    };
    window.__s3hold = function () { playing = false; };
    window.__s3moves = function () { return frames.length > 0; };
    for (var name in api) window[name] = api[name];
})();
`;
