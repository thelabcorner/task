import { Component, type ErrorInfo, type ReactNode } from "react";
import { presentRecovery } from "../recovery-surface";

type Props = { children: ReactNode };
type State = { error: Error | null };

function asError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}

export class RootErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(cause: Error): Partial<State> {
    return { error: asError(cause) };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("Task render failed", error, info.componentStack);
    presentRecovery({
      kind: "render",
      detail: [error.stack || error.message, info.componentStack].filter(Boolean).join("\n\n"),
    });
  }

  render() {
    return this.state.error ? null : this.props.children;
  }
}
