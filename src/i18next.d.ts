// Types for i18next. The keys are the English text and the locale files are not
// typed into i18next, so a key is any string; several helpers take `t` as a
// plain `(key: string, options?) => string`. i18next 27 types `t()` strictly
// by default (`strictInterpolationChecks`), which rejects that shape and an
// options object that may be undefined; this keeps the types `t()` had in 26.
import 'i18next';

declare module 'i18next' {
    interface CustomTypeOptions {
        strictInterpolationChecks: false;
    }
}
