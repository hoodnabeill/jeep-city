import { Component, type ErrorInfo, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";

/**
 * One screen that fails to draw (a bad number in old data, say) shows a message with a way back instead of blanking the
 * whole app until a reload. Keyed by the route in App, so moving to another page starts clean.
 */
export class ErrorBoundary extends Component<{ children: ReactNode; full?: boolean }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error, info: ErrorInfo) { console.error("screen failed to draw", error, info.componentStack); }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="lock-note" role="alert" style={this.props.full ? { margin: 24 } : undefined}>
        <TriangleAlert />
        <div>
          <b>الشاشة دي مش راضية تفتح بسبب رقم غلط في البيانات.</b><br />
          لو في أمر شغل أو بيان فيه كمية أو سعر كبير بالغلط، صلّحه من شاشته أو بلّغ الإدارة.<br />
          <span className="row" style={{ gap: 16, marginTop: 8 }}>
            {history.length > 1 && <button type="button" className="link" style={{ border: 0, background: "none", padding: 0 }} onClick={() => history.back()}>رجوع</button>}
            <a className="link" href="#/">الرئيسية</a>
            <button type="button" className="link" style={{ border: 0, background: "none", padding: 0 }} onClick={() => location.reload()}>إعادة تحميل</button>
          </span>
        </div>
      </div>
    );
  }
}
