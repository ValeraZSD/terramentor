// "Mm-hm", "yes", "okay": what a listener says to show that they follow. The
// engine stops for it as for a question; the talk goes on where it was.

/** A hum as it is written: mm, mhm, uh-huh, aha, hmm, oh. The engine picks the script by itself: "uh-huh" from an English speaker came as 아하 and as أها. */
const HUM = /^(?:m+(?:h+m+)?|h+m+|u+h+|h+u+h+|a+h+|a+h+a+|o+h+|e+h+|e+m+|u+m+|м+(?:х+м+)?|х+м+|а+(?:г+а+|х+а*)|у+(?:г+у+|х+)|э+(?:м+|х+)?|о+х*|[嗯哼啊哈哦噢唔呃喔]+|[아어으음흠응허하흐오]+|[うんふむーっ]+|[あア][ーあア]*[はハッっ]*|[أإاآ]?(?:ه+ا*|م+|هم+)|अ?हा|उ?हू?ँ?|अ?म्+म*|ह?म्+म*|อื+[มอ้]*|อ่?าฮะ|μ+|αχα|מ+|אה+א?)$/u;

/** Said while listening, in the app's languages; also as the engine writes them in another script. */
const FOLLOWING = new Set((
    'yes yeah yep yup ok okay okey right sure mkay oke ja jep klopt precies jawel jaja genau klar stimmt oui ouais daccord voilà sí si vale claro ajá sì già certo va bene sim tá certo isso uhum '
    + 'так ага угу добре ясно да ок окей хорошо понятно ладно tak aha dobrze jasne okej evet tamam peki tabii ya iya oke baik vâng dạ ừ ờ ừm được '
    + 'نعم أها اها آها أجل اجل حسنا أوكي اوكي أوكيه اوكيه تمام ایم ام آره بله باشه خب اوهوم हाँ हां हा जी ठीक है अच्छा हम्म ओके '
    + '嗯 嗯嗯 哦 噢 啊 对 對 对对 是 是的 好 好的 行 明白 はい うん うんうん ええ そう そうですね なるほど オーケー ふむ 네 예 응 어 음 그래 맞아요 알겠어요 오케이 ครับ ค่ะ ใช่ โอเค อ๋อ ναι εντάξει כן אוקיי হ্যাঁ আচ্ছা হুম'
).split(' '));
/** The same sound twice, written as one word, says no: "uh-uh", "mm-mm". */
const NO = /(?<![\p{L}\p{M}])(u+h+|m+|e+h+|n+u+h+)-\1(?![\p{L}\p{M}])/iu;
/** Asks: also the Greek question mark, which is written as a semicolon. */
const ASKS = /[?？؟\u037e]|;\s*$/;
/** Two words that only together say no more than that. */
const PAIRS = new Set(['i see', 'got it', 'all right', 'ik snap', 'ik begrijp', 'ich verstehe', 'je vois', 'd accord', 'de acuerdo', 'ho capito', 'я понял', 'я поняла', 'я розумію']);
/** "Mm-hm, yes, okay": more words than this are a turn of their own. */
const MOST = 3;

/**
 * Whether these words only say that the learner follows. A question never does, and nor does any word
 * outside the list: "no", "wait" and "why" stop the tutor.
 * @param {string} text
 */
export function isListening(text) {
    if (ASKS.test(text) || NO.test(text)) return false;
    const words = text.normalize('NFC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || [];
    if (!words.length || words.length > MOST) return false;
    for (let i = 0; i < words.length; i++) {
        if (PAIRS.has(`${words[i]} ${words[i + 1]}`)) i++;
        else if (!HUM.test(words[i]) && !FOLLOWING.has(words[i])) return false;
    }
    return true;
}
