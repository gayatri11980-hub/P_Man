import { Component, type ErrorInfo, type ReactNode } from "react";
import { playables } from "../game/playables";

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
}

export class GameErrorBoundary extends Component<Props, State> {
  override state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    playables.logError();
  }

  private handleReload = () => {
    this.setState({ hasError: false });
    window.location.reload();
  };

  override render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="fixed inset-0 flex items-center justify-center game-bg p-6 text-center">
          <div className="max-w-sm">
            <h1 className="title-text text-4xl">CHOMP 3D</h1>
            <p className="mt-4 text-sm text-muted-foreground">
              Something went wrong while rendering the maze.
            </p>
            <button className="play-btn mt-6" onClick={this.handleReload}>
              Reload
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
