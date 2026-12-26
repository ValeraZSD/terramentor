import { Component, ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from './ui/Button';
import { Explain } from './ui/Disclosure';

interface ErrorBoundaryProps {
    children: ReactNode;
    /** Override the default fallback UI */
    fallback?: (error: Error, reset: () => void) => ReactNode;
    /** Helps identify which boundary caught the error in logs */
    componentName?: string;
    /** Told what was caught, as it is caught. For a caller that can DO something
     *  about a particular kind of failure — a route whose chunk did not arrive
     *  asks the freshness watcher whether the build moved under it. */
    onError?: (error: Error, errorInfo: ErrorInfo) => void;
    /** Told that the reader pressed the retry. The boundary clears its own state
     *  either way; a caller that must also rebuild something before the next
     *  render — see `RouteChunk` — hangs it here. */
    onReset?: () => void;
}

interface ErrorBoundaryState {
    hasError: boolean;
    error: Error | null;
    errorInfo: ErrorInfo | null;
}

/**
 * Catches JavaScript errors anywhere in the child component tree,
 * logs them, and displays a fallback UI instead of crashing the entire app.
 *
 * Place at the root of the application and around major sections
 * (Workspace, Settings) to isolate failures.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
    constructor(props: ErrorBoundaryProps) {
        super(props);
        this.state = { hasError: false, error: null, errorInfo: null };
    }

    static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
        return { hasError: true, error };
    }

    componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
        const scope = this.props.componentName || 'Application';
        console.error(`[ErrorBoundary:${scope}] Caught error:`, error);
        console.error(`[ErrorBoundary:${scope}] Component stack:`, errorInfo.componentStack);
        this.setState({ errorInfo });
        this.props.onError?.(error, errorInfo);
    }

    handleReset = (): void => {
        this.setState({ hasError: false, error: null, errorInfo: null });
        this.props.onReset?.();
    };

    render(): ReactNode {
        if (!this.state.hasError || !this.state.error) {
            return this.props.children;
        }

        if (this.props.fallback) {
            return this.props.fallback(this.state.error, this.handleReset);
        }

        return <DefaultErrorFallback
            error={this.state.error}
            onReset={this.handleReset}
        />;
    }
}

interface DefaultErrorFallbackProps {
    error: Error;
    onReset: () => void;
}

/** What broke, for a bug report: closed, because the reader can only press the
 *  button above it. */
function CrashDetails({ error }: { error: Error }) {
    const { t } = useTranslation();
    return (
        <Explain summary={t("Technical details")} className="mt-3 text-start">
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words text-xs text-muted">{error.stack || error.message}</pre>
        </Explain>
    );
}

/** The error screen every boundary draws unless it was given another one.
 *  Exported because `RouteChunk` needs it for the half of its failures that are
 *  ordinary crashes, having taken over the other half. */
export function DefaultErrorFallback({ error, onReset }: DefaultErrorFallbackProps) {
    const { t } = useTranslation();
    return (
        <div className="h-full flex items-center justify-center p-6 page-canvas">
            <div role="alert" className="max-w-md w-full bg-surface rounded-xl border border-line p-6">
                <div className="flex items-start gap-3 mb-5">
                    <AlertTriangle className="mt-1 w-5 h-5 shrink-0 text-warning" aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                        <h2 className="text-lg font-semibold text-strong">{t("This screen stopped working")}</h2>
                        <p className="mt-1 text-normal">{t("What you saved is safe. Press Try again, or reload the page if it comes back.")}</p>
                    </div>
                </div>
                <Button variant="primary" size="lg" block onClick={onReset} icon={<RefreshCw className="w-4 h-4" aria-hidden="true" />}>
                    {t("Try again")}
                </Button>
                <CrashDetails error={error} />
            </div>
        </div>
    );
}

/**
 * The workspace's own fallback: more compact, because the workspace is drawn
 * inside a tab layout rather than as a whole screen.
 *
 * A COMPONENT, not a piece of JSX built inside the `fallback` callback: that
 * callback runs inside the boundary's `render`, so a `useTranslation()` in it
 * would be a hook called from another component's render. Returning an element
 * puts the hook back where it belongs.
 */
export function WorkspaceErrorFallback({ error, onReset }: { error: Error; onReset: () => void }) {
    const { t } = useTranslation();
    return (
        <div className="h-full flex items-center justify-center p-6 page-canvas">
            <div role="alert" className="max-w-sm w-full text-center">
                <AlertTriangle className="w-10 h-10 text-warning mx-auto mb-3" aria-hidden="true" />
                <h3 className="text-base font-semibold text-strong mb-1">
                    {t("This screen stopped working")}
                </h3>
                <p className="text-normal mb-4">
                    {t("What you saved is safe. Press Try again, or reload the page if it comes back.")}
                </p>
                <Button variant="primary" onClick={onReset}>
                    {t("Try again")}
                </Button>
                <CrashDetails error={error} />
            </div>
        </div>
    );
}

/** The same fallback as a `fallback` prop, for `RouteChunk`. */
export const workspaceFallback = (error: Error, reset: () => void): ReactNode =>
    <WorkspaceErrorFallback error={error} onReset={reset} />;