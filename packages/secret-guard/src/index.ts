export { type ScanOptions, type SecretFinding, scanText } from './secret_detector.ts';
export {
    type Confidence,
    type GuardOptions,
    type GuardRefusal,
    type GuardResult,
    type RefusalReason,
    type RefusedFinding,
    type WriteGuard,
    describeRefusal,
    guardWrite,
    requireGuard,
} from './guard.ts';
