import React from "react";

interface Props {
    children: React.ReactNode;
    /** What failed, in the rider's terms ("The map", "This page") */
    label?: string;
    /** Content kept above the message, so the page's navigation stays usable */
    chrome?: React.ReactNode;
    /** Hide the fallback the same way the page it replaces would be hidden */
    hidden?: boolean;
}

/**
 * Catches a render error in one part of the page and shows a reload message there, so one broken panel
 * doesn't blank the map or the rest of the site.
 */
export default class ErrorBoundary extends React.Component<Props, { failed: boolean }> {
    state = { failed: false };

    static getDerivedStateFromError() {
        return { failed: true };
    }

    componentDidCatch(error: unknown) {
        console.error("Panel failed to render:", error);
    }

    render() {
        if (!this.state.failed) return this.props.children;
        return (
            <div hidden={this.props.hidden}>
                {this.props.chrome}
                <div className="error-panel" role="alert">
                    <p className="error-title">Something went wrong — reload</p>
                    <p className="muted">{this.props.label ?? "This part of the page"} couldn't be shown. The rest of the site still works.</p>
                    <button type="button" className="error-reload" onClick={() => window.location.reload()}>Reload</button>
                </div>
            </div>
        );
    }
}
