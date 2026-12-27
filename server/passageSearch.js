// Keyword search over the learner's documents, asked in the learner's own words.
//
// A question is not a query: "Why doesn't a plant cell burst?" is a syntax
// error to FTS5 (`'`, `?`, `-`, `"`, a bare AND), and as a list of words that
// must ALL match it finds nothing, because the book never says "why" or
// "burst". So the question is read into the words that carry it, each asked on
// its own and always quoted, and a passage is scored by how much of the
// question it holds, a rare word counting for more than a common one.
//
// Three things the index (`documents_fts`, unicode61, no stemming) does not do:
//   - endings: a word is also asked for by its beginning ("enzymes", "enzyme");
//   - scripts written without spaces: the index holds a whole Chinese, Japanese
//     or Thai clause as one word, so their words (Intl.Segmenter) are looked for
//     inside the text itself, in one pass over the chunks;
//   - relevance: a passage holding too small a share of the question is left
//     out, so a question the documents do not answer finds nothing.

import db from './database.js';
import { statementCache } from './statements.js';

/** A question is read up to this many characters, and this many words of it. */
const QUESTION_CHARS = 1000;
const MAX_WORDS = 16;
/** A word met by its beginning only counts for this much of the word itself. */
const BY_BEGINNING = 0.8;
/** ...and a Korean word read as a shorter noun and its particle for this much. */
const BY_SPLIT = 0.6;
/** What a passage gains in order, never towards the floor, for holding the question's neighbouring words side by side. */
const SIDE_BY_SIDE = 0.25;
/** The share is measured against at most this many words, the most telling: a long message is mostly not its question. */
const SHARE_WORDS = 6;
/** The share of the question a passage must hold to be handed over. */
const FLOOR = 0.35;
/**
 * ...and at least this much of what the library's best passage holds. A weak
 * match in the open course gives way to the file elsewhere that answers, which
 * the assistant asks for when the course finds nothing.
 */
const OF_THE_BEST = 0.5;

// Words that ask, point, join, greet or say what kind of answer is wanted, and
// name nothing the answer is about, by interface language. One
// language's list is used per question (the one most of its words are in):
// "war" is German for "was" and must not drop out of an English question.
// Words of scripts without spaces are as Intl.Segmenter cuts them.
const FILLER = {
    en: 'the a an and or but if then than so of to in on at by for from with without into onto over under about as is are was were be been being am do does did done doing don doesn didn isn aren wasn weren won can cannot could would should will shall may might must have has had having not no nor what when where which who whom whose why how that this these those there here it its i me my mine we us our you your he him she her they them their one some any all also just only very more most much many get gets got let ve re ll explain tell show give describe please help understand mean means again say says said know want think thing things happen happens happened called put too enough come comes take takes during between define definition describes summarise summarize summary briefly brief short simple simply terms example examples difference differences different compare compared comparison purpose mentioned mention totally really forgot forget remember confused stuck teacher lesson hi hello hey thanks thank ok okay yes still need revise study before after until because make makes made',
    de: 'der die das den dem des ein eine einen einem einer eines und oder aber wenn dann als so von zu zum zur in im an am auf bei für mit ohne aus über unter um durch nach vor ist sind war waren sein bin bist wird werden wurde wurden kann können konnte soll sollte muss müssen hat haben hatte nicht kein keine was wann wo welche welcher welches wer wen wem warum wieso weshalb wie dass dieser diese dieses es ich mir mich mein wir uns du dein er ihn sie ihr ihre man auch nur noch mal mehr viel erkläre erklären bitte bedeutet heißt passiert definiere definition fasse zusammen kurz einfach einfachen worten beispiel beispiele unterschied unterschiede vergleiche hallo danke lehrer lehrerin vergessen',
    nl: 'de het een en of maar als dan dus van te tot in op aan bij voor met zonder uit over onder om door naar na is zijn was waren ben bent wordt worden werd werden kan kunnen kon zou moet moeten heeft hebben had doet doen deed niet geen wat wanneer waar welke welk wie waarom hoe dat die dit deze er het ik mij me mijn wij we ons je jij jouw u hij hem zij ze hun men ook nog maar eens meer veel eigenlijk leg uit uitleggen alsjeblieft betekent gebeurt definieer definitie samenvatting samenvatten vat samen kort simpel simpele eenvoudig woorden voorbeeld voorbeelden verschil verschillen vergelijk tussen hallo hoi bedankt docent leraar vergeten',
    fr: 'le la les un une des du de d l et ou mais si alors que qu quoi qui quand où quel quelle quels quelles pourquoi comment dans en sur sous à au aux par pour avec sans vers chez est sont était étaient être suis es sera a ai as ont avait avoir fait faire font peut peuvent pouvoir doit ne n pas plus aucun ce c cet cette ces ça cela il elle ils elles on je j me m moi mon ma mes nous notre vous votre tu te ton se s son sa ses y lui leur aussi très explique expliquer signifie passe passé définis définir définition résume résumer résumé bref brièvement simple simplement termes exemple exemples différence différences compare entre bonjour salut merci professeur prof oublié',
    es: 'el la los las un una unos unas y o pero si entonces de del a al en con sin por para sobre entre hasta desde es son era eran ser fue fueron está están estar estoy hay ha han había haber hace hacer hacen puede pueden poder debe no ni que qué cuándo cuando dónde donde cuál cuáles quién quien quiénes por porqué cómo como ese esa eso este esta esto estos estas lo le les se me mi yo tú tu su sus nos nosotros usted también muy más mucho explica explicar significa pasa define definir definición resume resumen brevemente breve simple sencillo términos ejemplo ejemplos diferencia diferencias compara hola gracias profesor profesora olvidé',
    it: 'il lo la i gli le un uno una e o ma se allora di del della dei delle dello a al alla ai alle in nel nella nei nelle con senza per su sul sulla da dal dalla tra fra è sono era erano essere sia ha hanno ho aveva avere fa fare può possono deve non né che cosa cos quando dove quale quali qual chi perché come questo questa questi queste quello quella ci si mi io tu suo sua loro noi voi anche molto più c l d dell nell all spiega spiegare significa succede definisci definizione riassumi riassunto brevemente breve semplice semplici parole esempio esempi differenza differenze confronta ciao grazie professore professoressa dimenticato',
    pt: 'o a os as um uma uns umas e ou mas se então de do da dos das em no na nos nas com sem por para pelo pela sobre entre até é são era eram ser foi foram está estão estar há tem têm tinha ter faz fazer pode podem deve não nem que quê quando onde qual quais quem porque porquê como esse essa isso este esta isto ele ela eles elas eu me meu minha nós você vocês seu sua lhe também muito mais explique explicar significa acontece defina definir definição resuma resumo brevemente breve simples termos exemplo exemplos diferença diferenças compare olá oi obrigado obrigada professor professora esqueci',
    id: 'yang dan atau tetapi tapi jika kalau maka dari ke di pada dengan tanpa untuk oleh dalam tentang adalah ialah itu ini apa apakah kapan mana dimana siapa mengapa kenapa bagaimana gimana berapa tidak bukan ada bisa dapat akan sudah telah harus saya aku kamu anda dia mereka kita kami nya juga saja lagi lebih sangat jelaskan tolong artinya terjadi definisikan definisi ringkas rangkum ringkasan singkat sederhana contoh perbedaan beda bandingkan antara halo terima kasih pertanyaan guru lupa',
    pl: 'i a lub albo ale jeśli to z ze w we na do od po za przez przy dla o u pod nad bez jest są był była było były być będzie może mogą można musi ma mają nie ani co czego czym kiedy gdzie jaki jaka jakie jakiego który która które kto kogo dlaczego czemu jak czy ten ta te tego tej tym się ja mnie mi mój ty ty on ona ono oni ich jego jej my nas także też tylko bardzo więcej wyjaśnij proszę znaczy oznacza dzieje zdefiniuj definicja podsumuj streść krótko prosto prostych słowach przykład przykłady różnica różnice różni porównaj między cześć dzięki dziękuję pytanie nauczyciel zapomniałem zapomniałam',
    cs: 'a i nebo ale jestli když pak než tak z ze v ve na do od po za přes při pro o u pod nad bez je jsou byl byla bylo byly být bude může mohou lze musí má mají ne ani co čeho čem kdy kde jaký jaká jaké jakého který která které kdo koho proč jak zda ten ta to toho té tom se si já mě mi můj ty on ona ono oni jejich jeho její my nás také taky jen velmi více vysvětli vysvětlete prosím znamená význam děje definuj definice shrň shrňte stručně jednoduše jednoduchými slovy příklad příklady rozdíl rozdíly porovnej mezi ahoj díky děkuji otázka učitel zapomněl zapomněla',
    ro: 'și sau dar dacă atunci decât deci de la în pe cu fără din spre prin pentru despre sub peste între un o una al a ai ale lui le se să că este sunt era erau fi fost va poate pot trebuie are au nu ce cine când unde care cum oare acest această acesta aceasta aceste el ea ei ele eu mie mi meu tu noi voi doar foarte mai explică explicați vă rog înseamnă definește definiți definiție rezumă rezumat scurt simplu simple cuvinte exemplu exemple diferența diferență diferențe compară comparați salut mulțumesc întrebare profesor uitat',
    sv: 'och eller men om så än av till i på vid för från med utan in ur över under genom efter före en ett är var vara varit blir bli kan kunde ska skulle måste har hade inte ingen inget vad när vilken vilket vilka vem varför hur att den det de denna detta dessa jag mig min mitt vi oss du din han hon man också bara mycket mer förklara snälla betyder händer definiera definition sammanfatta kort enkelt enkla ord exempel skillnad skillnaden skillnader jämför mellan hej tack fråga lärare glömde',
    he: 'של את עם על אל מן כי אם או גם רק אבל אז זה זו זאת אלה אלו הוא היא הם הן אני אנחנו אתה מה מתי איפה איך למה מדוע האם איזה איזו אילו כמה היה הייתה היו יהיה להיות יש אין לא כן כל עוד מאוד יותר הסבר להסביר בבקשה פירוש משמעות הגדרה סכם סיכום בקצרה בפשטות פשוט דוגמה דוגמאות ההבדל הבדל השווה בין שלום תודה שאלה מורה שכחתי',
    tr: 've veya ya da ama fakat eğer ise ile için gibi kadar göre bir bu şu o ne nedir neden niçin niye nasıl nasıldır nerede nereye hangi hangisi kim kimdir kimdi kimin zaman mi mı mu mü mıdır midir dir var yok değil olarak olan olur oldu olacak ben sen biz siz onlar benim çok daha en de ki açıkla lütfen demek anlat tanımla tanımı özetle özet kısaca kısa basit basitçe örnek örnekler fark farkı farklar karşılaştır arasında arasındaki merhaba teşekkürler soru öğretmen öğretmenim unuttum',
    vi: 'là và hoặc hay nhưng nếu thì mà của ở trong trên dưới với không có cho từ đến về bởi được bị do gì nào khi đâu ai sao tại vì thế như các những một này đó kia tôi bạn nó họ chúng ta cũng rất hơn đã đang sẽ phải hãy giải thích nghĩa tóm tắt ngắn gọn giản ví dụ khác nhau biệt so sánh giữa xin chào ơn hỏi quên',
    ru: 'и а но или если то же ли бы не ни в во на с со к ко о об от до из за по под над при для без через между у как что чего чем чему кто кого кому когда где куда откуда почему зачем какой какая какое какие каких какую который которая которое которые сколько это этот эта эти этого тот та те я мне меня мы нас нам ты вы вас он его ему она её ее они их есть был была было были быть будет можно может могут нужно надо так там тут ещё еще уже очень более только также все всё объясни объясните расскажи пожалуйста значит означает такое такой происходит определение дай кратко коротко вкратце просто простыми словами пример примеры примера разница разницу отличие отличия отличается отличаются сравни привет здравствуйте спасибо вопрос учитель учительница забыл забыла',
    uk: 'і й та а але або чи якщо то ж би не ні в у на з із зі до від о об про за по під над при для без через між як що чого чим чому хто кого кому коли де куди звідки навіщо який яка яке які яких яку скільки це цей ця ці цього той я мені мене ми нас нам ти ви вас він його йому вона її вони їх є був була було були бути буде можна може можуть треба так там тут ще вже дуже більш тільки також все поясни поясніть розкажи будь ласка значить означає таке такий відбувається визначення дай коротко стисло просто простими словами приклад приклади прикладу різниця різницю відмінність відрізняється відрізняються порівняй привіт вітаю дякую питання вчитель вчителька забув забула',
    ar: 'في من إلى على عن مع بين بعد قبل عند هو هي هم أنا نحن أنت هذا هذه ذلك تلك الذي التي ما ماذا متى أين كيف لماذا لم لا لن من هل أي كم كان كانت يكون تكون أن إن أو و ثم قد كل اشرح معنى يعني عرف تعريف لخص ملخص باختصار ببساطة بسيط مثال أمثلة الفرق فرق قارن مرحبا شكرا سؤال المعلم نسيت',
    fa: 'و یا اما اگر از به در با برای تا بر که را این آن چه چی چیست کی کجا کدام چرا چگونه چطور چند است هست هستند بود بودند باشد شود می‌شود شد نیست نه من ما تو شما او آنها هم نیز خیلی یک توضیح بده یعنی تعریف خلاصه کوتاه ساده مثال نمونه تفاوت فرق مقایسه بین سلام ممنون سوال معلم',
    hi: 'और या लेकिन अगर तो का की के को में से पर ने है हैं था थी थे हो होता होती होते क्या कब कहाँ कहां कौन किस किसने क्यों कैसे कितना कितने यह ये वह वे मैं हम तुम आप मेरा उसका इस उस नहीं भी ही एक बहुत समझाओ बताओ मतलब परिभाषा परिभाषित संक्षेप संक्षिप्त सरल शब्दों उदाहरण अंतर फर्क तुलना बीच करो करें दो दीजिए नमस्ते धन्यवाद सवाल शिक्षक भूल गया',
    ko: '은 는 이 가 을 를 의 에 에서 와 과 도 무엇 무엇인가요 뭐 뭐예요 뭐야 뭔가요 언제 어디 어디인가요 어디서 어디에 누구 누가 왜 어떻게 어떤 어때요 어느 몇 얼마나 그 이것 그것 저 나 내 제가 우리 있나요 있어요 인가요 하나요 되나요 설명해 설명해줘 알려줘 오늘 정말 다시 수 것 때 더 안 잘 좀 정의 요약 요약해줘 간단히 쉽게 짧게 예 예시 예를 차이 차이가 차이는 차이점 차이점은 비교 비교해줘 안녕 안녕하세요 질문 선생님 선생님이',
    ja: 'は が を に へ と で の も から まで より や か ね よ です ます でし だ た て し する さ れ れる られ い いる ある あり なる なり まし ません ない なぜ 何 なに 何で なんで どう どうして どの どれ どこ いつ 誰 だれ どんな いくつ いくら これ それ あれ この その あの こと もの とき 時 説明 教え ください 意味 違い 定義 要約 簡単 短く 例 例え たとえば 比較 比べ こんにちは ありがとう 質問 先生 忘れ',
    zh: '的 了 是 在 有 和 与 或 而 但 如果 就 也 都 还 不 没 没有 吗 呢 吧 啊 什么 什麼 为什么 為什麼 怎么 怎麼 怎么样 怎样 如何 哪里 哪裡 哪 哪些 哪个 谁 誰 几 多少 时候 的时候 什么时候 这 那 这个 那个 我 我们 你 他 她 它 他们 会 會 能 可以 要 应该 被 把 对 从 到 里 请 解释 说明 一下 意思 做 是什么 再 定义 定義 总结 總結 概括 简单 簡單 简短 例子 举例 舉例 举 区别 區別 差别 不同 比较 比較 之间 之間 你好 谢谢 謝謝 问题 問題 老师 老師 忘了 给 給 與 還 沒 沒有 嗎 幾 多少 時候 的時候 什麼時候 這 這個 那個 我們 他們 應該 對 從 裡 請 解釋 說明 是什麼 之間 簡短',
    th: 'ที่ ซึ่ง และ หรือ แต่ ถ้า ก็ ของ ใน บน จาก กับ ให้ ได้ ไป มา เป็น คือ มี ไม่ อะไร เมื่อไร เมื่อไหร่ เมื่อใด ที่ไหน ไหน ใคร ทำไม อย่างไร ยังไง กี่ เท่าไร เท่าไหร่ ไร นี้ นั้น ผม ฉัน เรา คุณ เขา มัน จะ ต้อง ขึ้น ลง ด้วย อธิบาย หมายความ ว่า ครับ ค่ะ คะ ไหม เกิด ขึ้นได้ นิยาม สรุป สั้น สั้นๆ ง่าย ง่ายๆ ตัวอย่าง ต่าง แตกต่าง เปรียบเทียบ ระหว่าง สวัสดี ขอบคุณ คำถาม ครู ลืม',
};
const FILLER_SETS = Object.values(FILLER).map(list => new Set(list.split(' ')));

const NO_SPACES = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}ー\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}';
/** A run of a script written without spaces, or a word of any other. */
const RUN = new RegExp(`[${NO_SPACES}]+|(?:(?![${NO_SPACES}])[\\p{L}\\p{N}\\p{M}])+`, 'gu');
const IS_UNSPACED = new RegExp(`^[${NO_SPACES}]`, 'u');
/** One sentence with the mark that ends it. A dot inside "1.5" ends nothing. */
const SENTENCE = /(?:[^.!?\u3002\uFF01\uFF1F\u061F\n]|\.(?=\S))+[.!?\u3002\uFF01\uFF1F\u061F]*/gu;
const DEVANAGARI = /^\p{Script=Devanagari}/u;
/**
 * The index cuts a Hindi word at its vowel signs ("माँ" is stored as "म"), so it
 * is looked for in the text, without the sign that is its ending when two
 * letters are left.
 */
const devanagariStem = (word) => {
    const stem = word.replace(/\p{M}+$/u, '');
    return stem.replace(/\p{M}/gu, '').length > 1 ? stem : word;
};
const segmenter = new Intl.Segmenter('und', { granularity: 'word' });

const stmt = statementCache();

/** The beginning a word shares with its other endings, or null: too short to cut safely, or a number. */
function beginning(word) {
    if (!/^\p{L}/u.test(word)) return null;
    const n = word.length;
    if (/^\p{Script=Hangul}/u.test(word)) return n < 2 ? null : n < 3 ? word : word.slice(0, -1);
    // Two endings in the Cyrillic alphabets are as common on short words as on long ones.
    if (/^\p{Script=Cyrillic}/u.test(word)) return n < 4 ? null : word.slice(0, n - (n < 6 ? 1 : n < 9 ? 2 : 3));
    if (n < 4) return null;
    // A short word loses only a letter that can be an ending: "gates" is "gate", "liver" is not "live".
    if (n < 7) return n > 4 && /[aeinosuy]$/.test(word) ? word.slice(0, -1) : word;
    return word.slice(0, n - (n < 9 ? 2 : 3));
}

/** The particles that follow a Korean syllable, by whether it ends in a consonant. */
const PARTICLES = [[...'는가를와의에도로'], [...'은이을과의에도']];
/**
 * The forms of a Korean noun of one syllable, given bare or with its particle
 * ("빛", "빛은"), or null. "사과" is one word: 과 never follows a vowel. "회로" can
 * be read both ways, so for two syllables these forms stand beside the word.
 */
function oneSyllable(word) {
    if (!/^\p{Script=Hangul}{1,2}$/u.test(word)) return null;
    const after = PARTICLES[(word.charCodeAt(0) - 0xAC00) % 28 ? 1 : 0];
    return word.length === 1 || after.includes(word[1]) ? [word[0], ...after.map(p => word[0] + p)] : null;
}

/**
 * The spellings one word is written in: Russian ё and е, Arabic with and
 * without its article, a short word's plural, a one-syllable Korean noun's
 * particles, and each with its accents apart, as some PDFs store them.
 */
function spellings(word) {
    const out = [word];
    if (/[её]/.test(word)) {
        const plain = word.replace(/ё/g, 'е');
        out.push(plain);
        [...plain].forEach((c, i) => { if (c === 'е') out.push(`${plain.slice(0, i)}ё${plain.slice(i + 1)}`); });
    }
    if (/^\p{Script=Arabic}/u.test(word)) out.push(word.startsWith('ال') && word.length > 4 ? word.slice(2) : `ال${word}`);
    if (/^[a-z]{3}$/.test(word)) out.push(`${word}s`);
    if (/^[a-z]{3}s$/.test(word)) out.push(word.slice(0, -1));
    if (word.length === 1) out.push(...(oneSyllable(word) || []));
    return [...new Set(out.flatMap(w => [w, w.normalize('NFD')]))];
}

/**
 * The words of a question that say what it is about, each
 * `{ text, exact, begins, pair, inside }`: the first three after `text` are FTS5
 * expressions (every word quoted, so nothing in it is syntax), `inside` a piece
 * of text to look for where the index has no such word. `asks` marks the words of
 * a sentence that ends in a question mark, or of the last one when none does: they come first when a message has
 * more words than are read. [] for a question made of filler alone ("explain
 * this again?").
 */
export function questionWords(question) {
    const text = String(question ?? '').normalize('NFC').slice(0, QUESTION_CHARS);
    const shouting = text === text.toUpperCase();
    const found = [];
    for (const { 0: sentence, index } of text.matchAll(SENTENCE)) {
        const asks = /[?\uFF1F\u061F]/.test(sentence);
        for (const [run] of sentence.matchAll(RUN)) {
            if (IS_UNSPACED.test(run)) {
                for (const s of segmenter.segment(run)) if (s.isWordLike) found.push({ raw: s.segment, text: s.segment, inside: s.segment, asks, sentence: index });
            } else found.push({ raw: run, text: run.toLowerCase(), inside: DEVANAGARI.test(run) ? devanagariStem(run) : undefined, asks, sentence: index });
        }
    }
    let filler = FILLER_SETS[0], most = 0;
    for (const set of FILLER_SETS) {
        const n = found.filter(w => set.has(w.text)).length;
        if (n > most) { most = n; filler = set; }
    }
    const seen = new Map();
    const words = [];
    for (const [at, { raw, text: word, inside, asks, sentence }] of found.entries()) {
        if (seen.has(word)) { Object.assign(seen.get(word), { asks: seen.get(word).asks || asks, sentence }); continue; }
        // AND, IT, WHO in an ordinary sentence are names, not filler.
        const named = !shouting && raw.length > 1 && raw !== word && raw === raw.toUpperCase();
        if (!named && (filler.has(word) || (inside && [...word].every(c => filler.has(c))))) continue;
        // One letter is a name only as a capital or a Chinese character ("vitamin C", 心); a Korean syllable is a noun (빛), the "s" of "what's" is not.
        if (word.length < 2 && raw === word && /^(?![\p{Script=Han}\p{Script=Hangul}])\p{L}/u.test(word)) continue;
        if (inside) { words.push({ text: word, inside, asks, sentence }); seen.set(word, words.at(-1)); continue; }
        const start = beginning(word);
        words.push({
            text: word,
            asks,
            sentence,
            // The pair with the word right before it in the question ("AND gate").
            pair: words.length && words.at(-1).at === at - 1 && words.at(-1).exact ? `"${words.at(-1).text} ${start || word}"${start ? '*' : ''}` : null,
            at,
            exact: spellings(word).map(s => `"${s}"`).join(' OR '),
            begins: start && spellings(start).map(s => `"${s}"*`).join(' OR '),
            split: word.length > 1 && oneSyllable(word)?.flatMap(s => [s, s.normalize('NFD')]).map(s => `"${s}"`).join(' OR '),
        });
        seen.set(word, words.at(-1));
    }
    const last = Math.max(...words.map(w => w.sentence));
    if (!words.some(w => w.asks)) for (const w of words) w.asks = w.sentence === last;
    return words.length <= MAX_WORDS ? words : [...words.filter(w => w.asks), ...words.filter(w => !w.asks)].slice(0, MAX_WORDS);
}

/**
 * For each word, the chunks that hold it: Map(chunk id → 1, BY_BEGINNING or BY_SPLIT).
 * The index answers for words it can hold; the rest are looked for in the text,
 * all in one pass.
 */
function holders(words) {
    const maps = words.map(() => new Map());
    const scan = [];
    words.forEach((w, i) => {
        if (w.inside) return scan.push([i, w.inside]);
        try {
            const ids = stmt('SELECT rowid AS id FROM documents_fts WHERE documents_fts MATCH ?');
            if (w.split) for (const { id } of ids.all(w.split)) maps[i].set(id, BY_SPLIT);
            if (w.begins) for (const { id } of ids.all(w.begins)) maps[i].set(id, BY_BEGINNING);
            for (const { id } of ids.all(w.exact)) maps[i].set(id, 1);
        } catch {
            // A SQLite without FTS5 has no index: the text itself still answers.
            scan.push([i, w.text]);
        }
    });
    if (scan.length) {
        // Kana and Hangul stored with their marks apart are another text; Chinese never is.
        const forms = scan.map(([, t]) => [...new Set([t, t.normalize('NFD')])]);
        const cols = forms.map((f, k) => `(${f.map(() => 'instr(lower(content), ?) > 0').join(' OR ')}) AS w${k}`).join(', ');
        for (const row of stmt(`SELECT id, ${cols} FROM document_chunks`).iterate(...forms.flat())) {
            scan.forEach(([i], k) => { if (row[`w${k}`]) maps[i].set(row.id, 1); });
        }
    }
    return maps;
}

/** Chunk id → how much of the question's neighbouring words it holds side by side, 0 to 1. */
function sideBySide(words) {
    const pairs = words.filter(w => w.pair);
    const held = new Map();
    try {
        const ids = stmt('SELECT rowid AS id FROM documents_fts WHERE documents_fts MATCH ?');
        for (const { pair } of pairs) for (const { id } of ids.all(pair)) held.set(id, (held.get(id) || 0) + 1 / pairs.length);
    } catch { /* no index: the order is by the words alone */ }
    return held;
}

/**
 * The index's own rank (bm25, lower is better) of the chunks holding any of the
 * words: which of two passages holding the same words says them more.
 */
function indexRanks(words) {
    const asked = words.filter(w => w.exact).map(w => (w.begins ? `${w.exact} OR ${w.begins}` : w.exact)).join(' OR ');
    if (!asked) return new Map();
    try {
        return new Map(stmt('SELECT rowid AS id, rank AS r FROM documents_fts WHERE documents_fts MATCH ?').all(asked).map(x => [x.id, x.r]));
    } catch { return new Map(); }
}

/**
 * The passages that answer a question best, by its words: rows
 * `{ chunk_id, content, doc_title, chunk_index, document_id }`, best first,
 * [] when none holds enough of it. With a topic AND its course given, documents
 * filed on either are read: a course's own files carry no topic.
 */
export function keywordPassages(question, { nodeId = null, projectId = null, projectWide = false } = {}, limit = 5) {
    const words = questionWords(question);
    if (!words.length) return [];
    // A deleted course's files count for nothing, in the weights as in the answer.
    const dead = stmt(`
        SELECT dc.id FROM documents /* with deleted */ d JOIN document_chunks dc ON dc.document_id = d.id
        WHERE d.id NOT IN (SELECT id FROM live_documents)
    `).all();
    const total = stmt('SELECT COUNT(*) AS n FROM document_chunks').get().n - dead.length;
    if (total < 1) return [];

    const maps = holders(words);
    for (const { id } of dead) for (const m of maps) m.delete(id);
    // How much a word tells: one no passage holds tells the most, one that
    // every passage holds next to nothing.
    const weights = maps.map(m => Math.log(1 + (total - m.size + 0.5) / (m.size + 0.5)));
    const most = (list) => [...list].sort((a, b) => b - a).slice(0, SHARE_WORDS).reduce((a, b) => a + b, 0);
    const asked = most(weights);
    // The sentence that asks is a question of its own: what was said around it
    // does not count against a passage that answers it.
    const askedThere = most(weights.filter((_, i) => words[i].asks));
    // Two sums: `held` meets the floor, where any ending of a word is the word
    // (in Korean or Turkish it seldom stands bare); `score` sets the order.
    const held = new Map(), heldThere = new Map(), score = new Map();
    maps.forEach((m, i) => {
        for (const [id, part] of m) {
            held.set(id, (held.get(id) || 0) + weights[i] / asked);
            if (words[i].asks) heldThere.set(id, (heldThere.get(id) || 0) + weights[i] / askedThere);
            score.set(id, (score.get(id) || 0) + part * weights[i] / asked);
        }
    });
    const share = (id) => Math.max(held.get(id), heldThere.get(id) || 0);
    const ids = [...held.keys()].filter(id => share(id) >= FLOOR);
    if (!ids.length) return [];
    for (const [id, part] of sideBySide(words)) if (score.has(id)) score.set(id, score.get(id) + SIDE_BY_SIDE * part);
    const rank = indexRanks(words);

    // Read across the library, then narrowed to the scope.
    const live = stmt(`
        SELECT dc.id, d.node_id, d.project_id, n.project_id AS topic_project
        FROM json_each(?) j JOIN document_chunks dc ON dc.id = j.value
        JOIN live_documents d ON d.id = dc.document_id LEFT JOIN live_nodes n ON n.id = d.node_id
    `).all(JSON.stringify(ids));
    // By the whole message: a one-word closing question must not shut out what the rest of it asked for.
    const floor = OF_THE_BEST * live.reduce((best, r) => Math.max(best, held.get(r.id)), 0);
    const inScope = (r) => (!nodeId && !projectId)
        || (nodeId && r.node_id === Number(nodeId)) || (projectId && r.project_id === Number(projectId))
        || (projectWide && projectId && r.topic_project === Number(projectId));
    const passage = stmt(`
        SELECT dc.id AS chunk_id, dc.content, d.title AS doc_title, dc.chunk_index, dc.document_id
        FROM document_chunks dc JOIN live_documents d ON d.id = dc.document_id WHERE dc.id = ?
    `);
    return live.filter(r => inScope(r) && share(r.id) >= floor)
        .sort((a, b) => score.get(b.id) - score.get(a.id) || (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0) || a.id - b.id)
        .slice(0, limit)
        .map(r => passage.get(r.id));
}
