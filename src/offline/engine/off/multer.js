// Reads uploads off a request. The page hands the engine the parsed body.
const passes = () => (_req, _res, next) => next();
const multer = () => ({ single: passes, array: passes, fields: passes, none: passes, any: passes });
export default Object.assign(multer, { memoryStorage: () => null, diskStorage: () => null, MulterError: class extends Error { } });
