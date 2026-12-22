#!/usr/bin/env node
// Writes what the iPhone app takes from elsewhere: its words from the Android app, its pictures
// from the app's one drawing (server/iconArt.js) and its version from mobile/package.json.
//
//   node mobile/tools/ios-resources.mjs [--out mobile/ios/App]
//
// Run it again when one of those changes; ios-project.test.mjs fails until then.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { crc32, deflateSync } from 'node:zlib';
import { INK_DARK, INK_LIGHT, appIconSvg, markOnlySvg } from '../../server/iconArt.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ANDROID = join(HERE, '..', 'android', 'app', 'src', 'main', 'res');
export const APP = join(HERE, '..', 'ios', 'App');

// ---- words ----------------------------------------------------------------

/** Android's folder names for a language, where the iPhone has another. */
const LANGUAGES = { in: 'id', zh: 'zh-Hans' };

/** The Android words the iPhone app shows, and the key each has here. */
const SHARED = {
    sign_in: 'sign_in',
    sign_in_again: 'sign_in_again',
    signed_out: 'signed_out',
    signed_in_as: 'signed_in_as %@',
    today_done: 'today_done',
    today_time: 'today_time',
    widget_label: 'widget_label',
    widget_description: 'widget_description',
    share_not_pdf: 'share_not_pdf',
    share_too_big: 'share_too_big',
    share_failed: 'share_failed',
};

/** The same for the words that go with a number, which here is a part of the key. */
const COUNTED = ['topics_today', 'due_count', 'topics_unit', 'cards_unit', 'topics_short', 'cards_short'];

/** Words only the iPhone needs: a share sheet cannot open its app there, and the phone asks for a reason before the camera and the microphone. */
const OWN = {
    share_saved: {
        en: 'Open Terramentor to add this PDF.',
        ar: 'يمكن إضافة ملف PDF هذا بعد فتح Terramentor.',
        de: 'Öffne Terramentor, um dieses PDF hinzuzufügen.',
        es: 'Abre Terramentor para añadir este PDF.',
        fa: 'برای افزودن این PDF، Terramentor را باز کنید.',
        fr: 'Ouvrez Terramentor pour ajouter ce PDF.',
        hi: 'यह PDF जोड़ने के लिए Terramentor खोलें।',
        id: 'Buka Terramentor untuk menambahkan PDF ini.',
        it: 'Apri Terramentor per aggiungere questo PDF.',
        ja: 'この PDF を追加するには Terramentor を開いてください。',
        ko: '이 PDF를 추가하려면 Terramentor를 열어 주세요.',
        nl: 'Open Terramentor om deze pdf toe te voegen.',
        pl: 'Otwórz Terramentor, aby dodać ten plik PDF.',
        pt: 'Abra o Terramentor para adicionar este PDF.',
        ru: 'Откройте Terramentor, чтобы добавить этот PDF.',
        th: 'เปิด Terramentor เพื่อเพิ่ม PDF นี้',
        tr: 'Bu PDF’yi eklemek için Terramentor’ı açın.',
        uk: 'Відкрийте Terramentor, щоб додати цей PDF.',
        vi: 'Mở Terramentor để thêm tệp PDF này.',
        'zh-Hans': '打开 Terramentor 即可添加此 PDF。',
    },
};

const REASONS = {
    NSCameraUsageDescription: {
        en: 'To scan a code and to photograph your work.',
        ar: 'لمسح رمز وتصوير حلولك.',
        de: 'Um einen Code zu scannen und deine Lösung zu fotografieren.',
        es: 'Para escanear un código y fotografiar tu trabajo.',
        fa: 'برای اسکن کد و عکس گرفتن از کارتان.',
        fr: 'Pour scanner un code et photographier votre travail.',
        hi: 'कोड स्कैन करने और अपने काम की फ़ोटो लेने के लिए।',
        id: 'Untuk memindai kode dan memotret pekerjaan Anda.',
        it: 'Per scansionare un codice e fotografare il tuo lavoro.',
        ja: 'コードの読み取りと、解答の撮影に使います。',
        ko: '코드를 스캔하고 작성한 답을 촬영하는 데 사용해요.',
        nl: 'Om een code te scannen en je werk te fotograferen.',
        pl: 'Aby zeskanować kod i sfotografować swoje rozwiązanie.',
        pt: 'Para ler um código e fotografar o seu trabalho.',
        ru: 'Чтобы сканировать код и фотографировать вашу работу.',
        th: 'เพื่อสแกนรหัสและถ่ายภาพงานของคุณ',
        tr: 'Kod taramak ve çalışmanızın fotoğrafını çekmek için.',
        uk: 'Щоб сканувати код і фотографувати вашу роботу.',
        vi: 'Để quét mã và chụp ảnh bài làm của bạn.',
        'zh-Hans': '用于扫描二维码和拍摄你的作答。',
    },
    NSMicrophoneUsageDescription: {
        en: 'To talk with your teacher.',
        ar: 'للتحدث مع معلمك.',
        de: 'Um mit deinem Tutor zu sprechen.',
        es: 'Para hablar con tu profesor.',
        fa: 'برای گفتگو با معلمتان.',
        fr: 'Pour parler avec votre professeur.',
        hi: 'अपने शिक्षक से बात करने के लिए।',
        id: 'Untuk berbicara dengan guru Anda.',
        it: 'Per parlare con il tuo insegnante.',
        ja: '先生と話すために使います。',
        ko: '선생님과 대화하는 데 사용해요.',
        nl: 'Om met je tutor te praten.',
        pl: 'Aby rozmawiać ze swoim nauczycielem.',
        pt: 'Para falar com o seu professor.',
        ru: 'Чтобы говорить с вашим учителем.',
        th: 'เพื่อพูดคุยกับครูของคุณ',
        tr: 'Öğretmeninizle konuşmak için.',
        uk: 'Щоб говорити з вашим учителем.',
        vi: 'Để trò chuyện với giáo viên của bạn.',
        'zh-Hans': '用于与你的老师对话。',
    },
};

const plain = (text) => text.trim()
    .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&amp;', '&')
    .replace(/\\(['"@?\\])/g, '$1').replaceAll('\\n', '\n');

function androidWords() {
    const all = {};
    for (const folder of readdirSync(ANDROID)) {
        const code = /^values(?:-([a-z]{2}))?$/.exec(folder);
        if (!code) continue;
        const xml = readFileSync(join(ANDROID, folder, 'strings.xml'), 'utf8');
        all[code[1] ? LANGUAGES[code[1]] ?? code[1] : 'en'] = {
            texts: Object.fromEntries([...xml.matchAll(/<string name="(\w+)"[^>]*>([\s\S]*?)<\/string>/g)].map((m) => [m[1], plain(m[2])])),
            plurals: Object.fromEntries([...xml.matchAll(/<plurals name="(\w+)">([\s\S]*?)<\/plurals>/g)].map((m) => [m[1],
                Object.fromEntries([...m[2].matchAll(/<item quantity="(\w+)">([\s\S]*?)<\/item>/g)].map((n) => [n[1], plain(n[2])]))])),
        };
    }
    return all;
}

const unit = (value) => ({ stringUnit: { state: 'translated', value } });

/** @param {Record<string, Record<string, object>>} keys key -> language -> what the catalog holds for it */
const catalog = (keys) => `${JSON.stringify({
    sourceLanguage: 'en',
    strings: Object.fromEntries(Object.keys(keys).sort().map((key) => [key, { extractionState: 'manual', localizations: keys[key] }])),
    version: '1.0',
}, null, 2)}\n`;

function words() {
    const android = androidWords();
    const languages = Object.keys(android).sort();
    const every = (what, of) => Object.fromEntries(languages.map((language) => {
        const text = of(language);
        if (!text) throw new Error(`${what} has no text in ${language}`);
        return [language, text];
    }));
    const texts = (from) => Object.fromEntries(Object.entries(from).map(([key, each]) => [key, every(key, (l) => each[l] && unit(each[l]))]));

    const app = texts(OWN);
    for (const [name, key] of Object.entries(SHARED)) {
        app[key] = every(name, (l) => android[l].texts[name] && unit(android[l].texts[name].replaceAll('%s', '%@')));
    }
    for (const name of COUNTED) {
        app[`${name} %lld`] = every(name, (l) => android[l].plurals[name] && {
            variations: { plural: Object.fromEntries(Object.entries(android[l].plurals[name]).map(([many, text]) => [many, unit(text.replaceAll('%s', '%lld'))])) },
        });
    }
    return {
        'Shared/Localizable.xcstrings': catalog(app),
        'App/InfoPlist.xcstrings': catalog(texts(REASONS)),
    };
}

// ---- version --------------------------------------------------------------

function version() {
    const { version: name } = JSON.parse(readFileSync(join(HERE, '..', 'package.json'), 'utf8'));
    const [major, minor, patch] = name.split('.').map(Number);
    return `// Written by mobile/tools/ios-resources.mjs from mobile/package.json.\nMARKETING_VERSION = ${name}\nCURRENT_PROJECT_VERSION = ${major * 10000 + minor * 100 + patch}\n`;
}

/** Every text file this script writes: path under mobile/ios/App -> text. */
export const texts = () => ({ ...words(), 'Config/Version.xcconfig': version() });

// ---- pictures -------------------------------------------------------------

/** A PNG with no alpha channel: the store takes no icon that has one. */
function opaquePng(canvas) {
    const { width, height } = canvas;
    const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
    const rows = Buffer.alloc(height * (1 + width * 3));
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const from = (y * width + x) * 4;
            const to = y * (1 + width * 3) + 1 + x * 3;
            rows[to] = data[from];
            rows[to + 1] = data[from + 1];
            rows[to + 2] = data[from + 2];
        }
    }
    const chunk = (type, body) => {
        const out = Buffer.alloc(body.length + 12);
        out.writeUInt32BE(body.length, 0);
        out.write(type, 4, 'latin1');
        body.copy(out, 8);
        out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
        return out;
    };
    const head = Buffer.alloc(13);
    head.writeUInt32BE(width, 0);
    head.writeUInt32BE(height, 4);
    head.set([8, 2, 0, 0, 0], 8);
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

async function pictures() {
    const { pngFromSvg, rasterizeSvg } = await import('../../server/iconRaster.js');
    const files = { 'App/Assets.xcassets/AppIcon.appiconset/icon.png': opaquePng((await rasterizeSvg(appIconSvg({}, 'maskable', 1024), 1024)).canvas) };
    for (const [name, ink] of [['light', INK_DARK], ['dark', INK_LIGHT]]) {
        const mark = markOnlySvg({ ink, grid: true, stroke: 2.2 });
        for (const scale of [2, 3]) files[`App/Assets.xcassets/LaunchMark.imageset/${name}@${scale}x.png`] = await pngFromSvg(mark, 200 * scale);
    }
    // The phone gives this one its colour. No grid and a heavier line, as in Android's small icon, and no room around it.
    const small = markOnlySvg({ stroke: 4.6 }).replace('viewBox="0 0 64 64"', 'viewBox="6 6 52 52"');
    for (const scale of [2, 3]) files[`Shared/Shared.xcassets/Mark.imageset/mark@${scale}x.png`] = await pngFromSvg(small, 26 * scale);
    return files;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const { out } = parseArgs({ options: { out: { type: 'string', default: APP } } }).values;
    const files = { ...texts(), ...await pictures() };
    for (const [name, content] of Object.entries(files)) {
        mkdirSync(dirname(join(out, name)), { recursive: true });
        writeFileSync(join(out, name), content);
    }
    console.log(`${Object.keys(files).length} files in ${out}`);
}
