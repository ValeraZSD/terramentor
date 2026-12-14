/**
 * A curve's formula written the way a textbook prints it, for the graph's key:
 * `pow(2,x)` is 2ˣ, `log(x)/log(2)` is ln x over ln 2, `0.5*x^2` is 0.5x².
 *
 * The formula is read with the parser function-plot itself reads it with
 * (mr-parser, under math-codegen), so the key names exactly the curve that is
 * drawn, and the TeX is built from the tree, never by rewriting the text: the
 * tree already knows that `2*x^2` squares only the x. Parentheses the tree does
 * not need are left out, and the ones it does need are put back.
 *
 * Pure: the TeX goes to the app's own KaTeX (MathText). Anything the walk does
 * not know (a conditional, an array) gives null, and the key shows the
 * expression as written instead of a guess at it.
 */
import { Parser, type MrNode } from 'mr-parser';

/** What the plot sanitizer writes for π (sanitizePlot.ts), and Math.E. */
const PI_TEXT = '3.141592653589793';
const E_TEXT = '2.718281828459045';

/** How tightly a piece binds: a piece binding looser than its place needs is put in parentheses. */
const SUM = 1, PRODUCT = 2, FRACTION = 2.5, NEGATED = 3, POWER = 4, ATOM = 5;

interface Tex {
    tex: string;
    prec: number;
    /** Another factor may follow it with no dot: 2x, x(x + 1). Not a function with a bare argument (sin x). */
    tail: boolean;
    /** It may follow another factor with no dot: not a number (2·3), a fraction or a minus. */
    head: boolean;
    /** A number alone: before a fraction it takes a dot, never reading as a mixed number. */
    number?: boolean;
    /** A function with its argument unbracketed (sin x): as a power's base it needs brackets. */
    open?: boolean;
}

const atom = (tex: string, head = true): Tex => ({ tex, prec: ATOM, tail: true, head });
const fit = (t: Tex, min: number): Tex => (t.prec < min || (t.open && min > NEGATED)
    ? atom(`\\left(${t.tex}\\right)`)
    : t);

const NAMED: Record<string, string> = {
    sin: '\\sin', cos: '\\cos', tan: '\\tan', cot: '\\cot', sec: '\\sec', csc: '\\csc',
    sinh: '\\sinh', cosh: '\\cosh', tanh: '\\tanh', coth: '\\coth',
    asin: '\\arcsin', acos: '\\arccos', atan: '\\arctan',
    // function-plot's log is the natural logarithm (Math.log).
    log: '\\ln', ln: '\\ln', log10: '\\log_{10}', log2: '\\log_{2}',
    min: '\\min', max: '\\max', sign: '\\operatorname{sgn}', sgn: '\\operatorname{sgn}',
};

function numberTex(text: string, decimalComma: boolean): Tex {
    if (text === PI_TEXT || Number(text) === Math.PI) return atom('\\pi');
    if (text === E_TEXT) return atom('e');
    const plain = (s: string) => (decimalComma ? s.replace('.', '{,}') : s);
    const m = /^(\d*\.?\d+)e([+-]?\d+)$/i.exec(text);
    if (m) return { tex: `${plain(m[1])} \\cdot 10^{${Number(m[2])}}`, prec: PRODUCT, tail: true, head: false };
    return { ...atom(plain(text), false), number: true };
}

function symbolTex(name: string): Tex {
    if (name === 'PI' || name === 'pi') return atom('\\pi');
    if (name === 'E') return atom('e');
    if (/^[A-Za-z]$/.test(name)) return atom(name);
    if (/^[A-Za-z]+[0-9]*$/.test(name)) return atom(`\\mathrm{${name}}`);
    throw new Error('name');
}

function functionTex(name: string, args: Tex[]): Tex {
    const [one, two] = args;
    if (args.length === 1) {
        if (name === 'sqrt') return atom(`\\sqrt{${one.tex}}`);
        if (name === 'cbrt') return atom(`\\sqrt[3]{${one.tex}}`);
        if (name === 'abs') return atom(`\\left|${one.tex}\\right|`);
        if (name === 'floor') return atom(`\\left\\lfloor ${one.tex}\\right\\rfloor`);
        if (name === 'ceil') return atom(`\\left\\lceil ${one.tex}\\right\\rceil`);
        if (name === 'exp') return { ...atom(`e^{${one.tex}}`), prec: POWER };
    }
    if (args.length === 2) {
        if (name === 'pow') return { ...atom(`${fit(one, ATOM).tex}^{${two.tex}}`), prec: POWER };
        if (name === 'nthRoot') return atom(`\\sqrt[${two.tex}]{${one.tex}}`);
    }
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(name)) throw new Error('name');
    const head = NAMED[name] ?? `\\operatorname{${name}}`;
    // sin x, but sin(2x): an argument that is one symbol or number goes unbracketed.
    if (args.length === 1 && NAMED[name] && one.prec === ATOM && !/\\left|\^|_|\\sqrt/.test(one.tex)) {
        return { ...atom(`${head} ${one.tex}`), tail: false, open: true };
    }
    return atom(`${head}\\left(${args.map(a => a.tex).join(', ')}\\right)`);
}

function walk(node: MrNode, decimalComma: boolean): Tex {
    const next = (n: MrNode | undefined): Tex => {
        if (!n) throw new Error('missing operand');
        return walk(n, decimalComma);
    };
    switch (node.type) {
        case 'BlockNode':
            if (node.blocks?.length !== 1) throw new Error('block');
            return next(node.blocks[0]);
        case 'ConstantNode':
            if (node.valueType !== 'number') throw new Error('constant');
            return numberTex(String(node.value), decimalComma);
        case 'SymbolNode':
            return symbolTex(String(node.name));
        case 'UnaryNode': {
            const a = fit(next(node.argument), NEGATED);
            if (node.op === '+') return a;
            if (node.op !== '-') throw new Error('unary');
            // −2x: the minus keeps what follows it a factor.
            return { tex: `-${a.tex}`, prec: NEGATED, tail: a.tail, head: false, number: a.number };
        }
        case 'FunctionNode':
            return functionTex(String(node.name), (node.args ?? []).map(next));
        case 'OperatorNode': {
            const args = node.args ?? [];
            if (node.op === '!' && args.length === 1) {
                // (x!)! keeps its brackets: x!! is the double factorial.
                const inner = next(args[0]);
                const twice = args[0].type === 'OperatorNode' && args[0].op === '!';
                return atom(`${twice ? `\\left(${inner.tex}\\right)` : fit(inner, ATOM).tex}!`, false);
            }
            if (args.length !== 2) throw new Error('operator');
            const l = next(args[0]);
            const negative = args[1].type === 'UnaryNode' && args[1].op === '-';
            switch (node.op) {
                case '+':
                    // x + (−2) is x − 2.
                    if (negative) return { tex: `${l.tex} - ${fit(next(args[1].argument), PRODUCT).tex}`, prec: SUM, tail: true, head: l.head };
                    return { tex: `${l.tex} + ${next(args[1]).tex}`, prec: SUM, tail: true, head: l.head };
                case '-':
                    return { tex: `${l.tex} - ${fit(next(args[1]), PRODUCT).tex}`, prec: SUM, tail: true, head: l.head };
                case '*': {
                    const r = next(args[1]);
                    const a = fit(l, PRODUCT), b = negative ? fit(r, ATOM) : fit(r, PRODUCT);
                    // 2x, 3 sin x, x(x + 1), (x − 1)(x − 2); a dot where juxtaposed factors would misread.
                    const juxtapose = a.tail && b.head && !(a.number && r.prec === FRACTION);
                    return {
                        tex: juxtapose ? `${a.tex} ${b.tex}` : `${a.tex} \\cdot ${b.tex}`,
                        prec: PRODUCT, tail: b.tail, head: a.head, open: b.open,
                    };
                }
                case '/':
                    return { tex: `\\frac{${l.tex}}{${next(args[1]).tex}}`, prec: FRACTION, tail: true, head: false };
                case '%':
                    return { tex: `${fit(l, PRODUCT).tex} \\bmod ${fit(next(args[1]), POWER).tex}`, prec: PRODUCT, tail: false, head: false };
                case '^':
                case '**': {
                    const base = fit(l, ATOM);
                    return { tex: `${base.tex}^{${next(args[1]).tex}}`, prec: POWER, tail: true, head: base.head };
                }
                default:
                    throw new Error('operator');
            }
        }
        default:
            throw new Error(node.type);
    }
}

/**
 * `y = …` in TeX for a function-plot expression, or null when the expression
 * is one this does not read (the key then shows it as written). A decimal
 * comma reader gets 0{,}5: KaTeX sets a bare comma as punctuation, with a space.
 */
export function formulaTex(fn: string, opts: { decimalComma?: boolean } = {}): string | null {
    if (typeof fn !== 'string' || !fn.trim() || fn.length > 400) return null;
    try {
        return `y = ${walk(new Parser().parse(fn), !!opts.decimalComma).tex}`;
    } catch {
        return null;
    }
}
