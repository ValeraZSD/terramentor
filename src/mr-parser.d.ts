// mr-parser 0.2: the parser function-plot reads every formula with (through
// math-codegen, see visuals/mathCodegen.cjs). Only what plotFormula.ts reads.
declare module 'mr-parser' {
    export interface MrNode {
        readonly type: string;
        op?: string;
        args?: MrNode[];
        argument?: MrNode;
        name?: string;
        value?: unknown;
        valueType?: string;
        blocks?: MrNode[];
    }
    export class Parser {
        parse(text: string): MrNode;
    }
}
