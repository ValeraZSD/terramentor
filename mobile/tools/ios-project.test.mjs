// What can be said about the iPhone project without a Mac: node --test "mobile/tools/*.test.mjs"
//
// The project file is read as Xcode reads it (an old-style property list), the property lists as
// XML, and both are held against the files on the disk and what the Swift code asks for.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { test } from 'node:test';
import { APP, texts } from './ios-resources.mjs';

const read = (path) => readFileSync(join(APP, path), 'utf8');
const swiftIn = (folder) => readdirSync(join(APP, folder)).filter((name) => name.endsWith('.swift')).map((name) => `${folder}/${name}`);
const found = (text, pattern) => [...text.matchAll(pattern)].map((m) => m[1]);

/** The project file: objects, lists and strings. Throws where Xcode would not open it. */
function openStep(text) {
    let at = 0;
    const skip = () => { while (at < text.length) {
        const rest = /^(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)/.exec(text.slice(at, at + 400));
        if (!rest) return;
        at += rest[0].length;
    } };
    const expect = (mark) => { skip(); assert.equal(text[at], mark, `at ${at}: ${text.slice(at, at + 40)}`); at++; };
    const word = () => {
        skip();
        const got = /^(?:"((?:[^"\\]|\\.)*)"|([\w./$]+))/.exec(text.slice(at, at + 2000));
        assert.ok(got, `at ${at}: ${text.slice(at, at + 40)}`);
        at += got[0].length;
        return got[1]?.replace(/\\(.)/g, '$1') ?? got[2];
    };
    const value = () => {
        skip();
        if (text[at] === '{') {
            const all = {};
            for (at++, skip(); text[at] !== '}'; skip()) {
                const key = word();
                assert.ok(!(key in all), `${key} is there twice`);
                expect('=');
                all[key] = value();
                expect(';');
            }
            at++;
            return all;
        }
        if (text[at] === '(') {
            const all = [];
            for (at++, skip(); text[at] !== ')'; skip()) { all.push(value()); expect(','); }
            at++;
            return all;
        }
        return word();
    };
    const all = value();
    skip();
    assert.equal(at, text.length);
    return all;
}

/** An XML property list. Throws on anything that is not one. */
function plist(text) {
    const tokens = [...text.replace(/^<\?xml[^>]*\?>\s*<!DOCTYPE[^>]*>/, '').matchAll(/<(\/?)([\w]+)([^>]*?)(\/?)>|([^<]+)/g)];
    let at = 0;
    const next = () => { while (tokens[at]?.[5]?.trim() === '') at++; return tokens[at++]; };
    const close = (tag) => { const end = next(); assert.ok(end?.[1] && end[2] === tag, `<${tag}> is not closed`); };
    const inner = (tag) => { const got = tokens[at]?.[5] ?? ''; if (tokens[at]?.[5] !== undefined) at++; close(tag); return got; };
    const value = (open = next()) => {
        assert.ok(open && !open[1] && !open[5], 'a value is missing');
        const [, , tag, , empty] = open;
        if (tag === 'true' || tag === 'false') { assert.ok(empty); return tag === 'true'; }
        if (tag === 'string') return empty ? '' : inner('string').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
        const all = tag === 'array' ? [] : {};
        assert.ok(tag === 'array' || tag === 'dict', `<${tag}>`);
        if (empty) return all;
        for (let token = next(); !token?.[1]; token = next()) {
            assert.ok(token, `<${tag}> is not closed`);
            if (tag === 'array') { all.push(value(token)); continue; }
            assert.equal(token[2], 'key');
            const key = inner('key');
            assert.ok(!(key in all), `${key} is there twice`);
            all[key] = value();
        }
        return all;
    };
    assert.equal(next()?.[2], 'plist');
    const all = value();
    close('plist');
    assert.equal(next(), undefined);
    return all;
}

const project = openStep(read('App.xcodeproj/project.pbxproj'));
const { objects } = project;
const of = (isa) => Object.entries(objects).filter(([, o]) => o.isa === isa);

/** Where each file reference lies, from the groups that hold it. */
const paths = {};
(function walk(id, at) {
    const one = objects[id];
    assert.ok(one, `${id} is in a group and nowhere else`);
    const here = one.path && one.sourceTree === '<group>' ? posix.join(at, one.path) : at;
    if (one.children) for (const child of one.children) walk(child, here);
    else if (one.sourceTree === '<group>') paths[id] = here;
})(objects[project.rootObject].mainGroup, '');

const targets = Object.fromEntries(of('PBXNativeTarget').map(([, target]) => {
    const phase = (isa) => target.buildPhases.map((id) => objects[id]).filter((p) => p.isa === isa).flatMap((p) => p.files.map((id) => objects[id]));
    const at = (builds) => builds.flatMap((b) => objects[b.fileRef].children ?? [b.fileRef]).map((id) => paths[id]);
    const settings = objects[target.buildConfigurationList].buildConfigurations.map((id) => objects[id].buildSettings);
    return [target.name, {
        settings, swift: at(phase('PBXSourcesBuildPhase')), resources: at(phase('PBXResourcesBuildPhase')),
        embeds: phase('PBXCopyFilesBuildPhase').map((b) => objects[b.fileRef].path),
        links: phase('PBXFrameworksBuildPhase').map((b) => objects[b.productRef].productName),
        info: plist(read(settings[0].INFOPLIST_FILE)), rights: plist(read(settings[0].CODE_SIGN_ENTITLEMENTS)),
        code: at(phase('PBXSourcesBuildPhase')).map(read).join('\n'),
    }];
}));

test('every id of the project file leads somewhere, and every file it names is there', () => {
    const ids = new Set(Object.keys(objects));
    for (const [id, one] of Object.entries(objects)) {
        for (const text of JSON.stringify(one).match(/"[0-9A-F]{24}"/g) ?? []) assert.ok(ids.has(text.slice(1, -1)), `${id} (${one.isa}) names ${text}`);
    }
    for (const path of Object.values(paths)) {
        // The build puts the client there.
        if (path !== 'App/Client') assert.ok(existsSync(join(APP, path)), path);
    }
    for (const [, one] of of('XCLocalSwiftPackageReference')) assert.ok(existsSync(join(APP, one.relativePath, 'Package.swift')), one.relativePath);
    const scheme = read('App.xcodeproj/xcshareddata/xcschemes/App.xcscheme');
    for (const id of found(scheme, /BlueprintIdentifier = "(\w+)"/g)) assert.equal(objects[id]?.name, 'App');
});

test('each target compiles its own folder and what it shares', () => {
    const shared = swiftIn('Shared');
    assert.deepEqual(targets.App.swift.toSorted(), [...swiftIn('App'), ...shared].toSorted());
    assert.deepEqual(targets.PhoneWidget.swift.toSorted(), [...swiftIn('Widget'), ...shared].toSorted());
    assert.deepEqual(targets.PhoneShare.swift.toSorted(), [...swiftIn('Share'), 'Shared/PhoneFolder.swift'].toSorted());
    assert.deepEqual(targets.App.embeds.toSorted(), ['PhoneShare.appex', 'PhoneWidget.appex']);
    assert.ok(targets.App.resources.includes('App/Client') && targets.App.resources.includes('App/PrivacyInfo.xcprivacy'));
    for (const [name, target] of Object.entries(targets)) {
        for (const module of ['PhoneLogic', 'Capacitor']) {
            const links = target.links.includes(module === 'Capacitor' ? 'CapApp-SPM' : module);
            assert.equal(links, new RegExp(`^import ${module}$`, 'm').test(target.code), `${name}: ${module}`);
        }
    }
});

test('the words, pictures and colours the code asks for are in its target', () => {
    for (const [name, target] of Object.entries(targets)) {
        const catalogs = target.resources.filter((path) => path.endsWith('.xcassets'));
        const words = JSON.parse(read(target.resources.find((path) => path.endsWith('Localizable.xcstrings')))).strings;
        const asked = [
            ...found(target.code, /String\(localized: "((?:[^"\\]|\\\((?:[^()]|\([^()]*\))*\))*)"/g),
            ...found(target.code, /(?:\bText|configurationDisplayName|\.description)\("(\w+)"\)/g),
        ].map((key) => key.replace(/\\\(Int\((?:[^()]|\([^()]*\))*\)\)/g, '%lld').replace(/\\\((?:[^()]|\([^()]*\))*\)/g, '%@'));
        assert.ok(asked.length > 0, name);
        for (const key of asked) assert.ok(words[key], `${name} says ${key}`);

        const drawn = found(target.code, /(?:UIColor\(named: |\bColor\(|\bImage\()"(\w+)"/g);
        if (name === 'App') drawn.push(...found(read('App/Base.lproj/LaunchScreen.storyboard'), /<(?:image|namedColor) name="(\w+)"/g), target.settings[0].ASSETCATALOG_COMPILER_APPICON_NAME);
        for (const one of drawn) assert.ok(catalogs.some((c) => ['imageset', 'colorset', 'appiconset'].some((kind) => existsSync(join(APP, c, `${one}.${kind}`, 'Contents.json')))), `${name} draws ${one}`);
    }
    for (const folder of ['App/Assets.xcassets', 'Shared/Shared.xcassets']) {
        for (const file of readdirSync(join(APP, folder), { recursive: true }).filter((f) => f.endsWith('Contents.json'))) {
            for (const image of JSON.parse(read(join(folder, file))).images ?? []) assert.ok(existsSync(join(APP, folder, dirname(file), image.filename)), image.filename);
        }
    }
});

test('every plural form in a catalog holds its number, which Xcode asks for', () => {
    const plurals = Object.entries(JSON.parse(read('Shared/Localizable.xcstrings')).strings).filter(([key]) => key.includes('%lld'));
    assert.equal(plurals.length, 6);
    for (const [key, { localizations }] of plurals) {
        for (const [language, { variations }] of Object.entries(localizations)) {
            for (const [many, { stringUnit }] of Object.entries(variations.plural)) {
                assert.equal(stringUnit.value.split('%lld').length, 2, `${key}, ${language}, ${many}`);
                // The words that stand under a number of their own: the app cuts at the line break.
                if (key.includes('_unit ')) assert.match(stringUnit.value, /^%lld\n[^\n]+$/, `${key}, ${language}, ${many}`);
            }
        }
    }
});

test('the property lists hold what the code and the phone read, in both builds', () => {
    const builds = ['Debug', 'Release'].map((build) => {
        const settings = {};
        (function take(name) {
            for (const line of read(`Config/${name}`).split(/\r?\n/)) {
                const more = /^#include "(.+)"/.exec(line)?.[1];
                const set = /^(\w+) = ?(.*)$/.exec(line);
                if (more) take(more);
                if (set) settings[set[1]] = set[2];
            }
        })(`${build}.xcconfig`);
        const filled = (text) => text.replace(/\$\((TM_\w+)\)/g, (_, name) => {
            assert.ok(name in settings, `${build} has no ${name}`);
            return filled(settings[name]);
        });
        return filled;
    });
    const [test_, real] = builds;
    for (const [name, target] of Object.entries(targets)) {
        for (const key of found(target.code, /forInfoDictionaryKey: "(\w+)"/g)) assert.ok(target.info[key], `${name} has no ${key}`);
        for (const filled of builds) filled(JSON.stringify([target.info, target.rights, target.settings]));
        // One folder for the app and its two helpers, whose ids begin with the app's.
        assert.equal(target.info.TMGroup, '$(TM_GROUP)');
        assert.deepEqual(target.rights['com.apple.security.application-groups'], ['$(TM_GROUP)']);
        assert.match(real(target.settings[0].PRODUCT_BUNDLE_IDENTIFIER), /^com\.terramentor\.app(\.\w+)?$/);
    }
    const { info, rights, code } = targets.App;
    assert.deepEqual(rights['com.apple.developer.associated-domains'].map(real), ['webcredentials:learn.terramentor.com']);
    assert.equal(test_('$(TM_HOST) $(TM_GROUP)'), 'tm-phone.test group.com.terramentor.app.dev');
    assert.deepEqual(info.BGTaskSchedulerPermittedIdentifiers, [`$(PRODUCT_BUNDLE_IDENTIFIER)${/bundleIdentifier \?\? ""\) \+ "([\w.]+)"/.exec(code)[1]}`]);
    assert.deepEqual(info.NSUserActivityTypes, [/private static let screen = "([\w.]+)"/.exec(code)[1]]);
    assert.equal(real(targets.PhoneWidget.info.TMPage), `${/static let page = "(\w+)"/.exec(code)[1]}://learn.terramentor.com`);
    assert.equal(targets.PhoneShare.info.NSExtension.NSExtensionPrincipalClass, '$(PRODUCT_MODULE_NAME).ShareViewController');
    // iOS ends an app that asks for one of these without its text. The menu of any picture on a page saves it to the photos,
    // and a button for files of any kind (a course's material) offers to film one, with sound.
    const reasons = Object.keys(info).filter((key) => key.endsWith('UsageDescription')).toSorted();
    assert.deepEqual(reasons, ['NSCameraUsageDescription', 'NSMicrophoneUsageDescription', 'NSPhotoLibraryAddUsageDescription']);
    const reasonWords = JSON.parse(read('App/InfoPlist.xcstrings')).strings;
    assert.deepEqual(Object.keys(reasonWords).toSorted(), reasons);
    for (const key of reasons) assert.equal(info[key], reasonWords[key].localizations.en.stringUnit.value);
    const scene = info.UIApplicationSceneManifest.UISceneConfigurations.UIWindowSceneSessionRoleApplication[0];
    assert.equal(scene.UISceneConfigurationName, /UISceneConfiguration\(name: "(\w+)"/.exec(code)[1]);

    const privacy = plist(read('App/PrivacyInfo.xcprivacy'));
    assert.equal(privacy.NSPrivacyTracking, false);
    // The kinds of call Apple wants a reason for: none is used, so none is listed.
    const logic = readdirSync(join(APP, '..', 'PhoneLogic/Sources/PhoneLogic')).map((name) => read(`../PhoneLogic/Sources/PhoneLogic/${name}`)).join('\n');
    assert.doesNotMatch(Object.values(targets).map((t) => t.code).join('\n') + logic, /UserDefaults|AppStorage|systemUptime|mach_absolute_time|attributesOfItem|(?:creation|modification)Date|volumeAvailableCapacity|activeInputModes/);
    assert.deepEqual(privacy.NSPrivacyAccessedAPITypes, []);
});

test('the plugin has every method the page may call', () => {
    const page = readFileSync(join(APP, '../../../src/phoneApp.ts'), 'utf8');
    const methods = found(/METHODS[^=]*= \[([\s\S]*?)\]/.exec(page)[1], /'(\w+)'/g);
    assert.ok(methods.length > 10);
    const plugin = read('App/PhonePlugin.swift');
    const listed = found(/pluginMethods: \[CAPPluginMethod\] = \[([\s\S]*?)\]/.exec(plugin)[1], /"(\w+)"/g);
    // Newer builds of the client come to the Android app only (src/utils/appBuild.ts); here the page is refused.
    for (const name of methods.filter((m) => m !== 'lookForBuild')) assert.ok(listed.includes(name), `the plugin has no ${name}`);
    assert.deepEqual(found(plugin, /@objc func (\w+)\(_ call: CAPPluginCall\)/g).toSorted(), listed.toSorted());
});

test('every header the client sends of its own reaches the site', () => {
    const client = join(APP, '../../../src');
    const code = readdirSync(client, { recursive: true }).filter((name) => /\.tsx?$/.test(name)).map((name) => readFileSync(join(client, name), 'utf8')).join('\n');
    // Read off a reply with get(); in any other place the client sends it.
    const sends = new Set([...code.matchAll(/(\.get\()?'(X-[A-Za-z-]+)'/g)].filter(([, read]) => !read).map(([, , name]) => name.toLowerCase()));
    assert.ok(sends.has('x-time-zone') && sends.has('x-answer'));
    const goes = found(/static let sent: Set<String> = \[([\s\S]*?)\]/.exec(read('../PhoneLogic/Sources/PhoneLogic/OwnRequest.swift'))[1], /"([\w-]+)"/g);
    for (const name of sends) assert.ok(goes.includes(name), `the app drops ${name}`);
});

test('words, version and icon are the ones of today', () => {
    for (const [path, text] of Object.entries(texts())) assert.equal(read(path).replaceAll('\r\n', '\n'), text, `${path}: run node mobile/tools/ios-resources.mjs`);
    const icon = readFileSync(join(APP, 'App/Assets.xcassets/AppIcon.appiconset/icon.png'));
    // Width, height, eight bits, colour without alpha.
    assert.deepEqual([icon.readUInt32BE(16), icon.readUInt32BE(20), icon[24], icon[25]], [1024, 1024, 8, 2]);
});
