import { Component } from "react";
import type { ReactNode, ErrorInfo } from "react";
import i18n from "./i18n";
import { reloadForChunkError } from "./utils/chunkReload";

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
}

export default class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("ErrorBoundary caught an error", error, info);
    reloadForChunkError(error);
  }

  render() {
    if (this.state.hasError) {
      return <div>{i18n.t("errorBoundary.pageLoadFailed")}</div>;
    }

    return this.props.children;
  }
}
