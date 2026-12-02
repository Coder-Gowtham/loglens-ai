import type { ReactNode } from "react";
import { LensMark } from "./AppBar";

// Sign-in / register frame. On wide screens the left side shows what LogLens
// actually does: one real-looking error, explained.
export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="auth">
      <section className="auth-preview" aria-label="Example of an analyzed log">
        <div className="brand brand-large">
          <LensMark />
          <span>LogLens</span>
        </div>
        <p className="auth-pitch">Paste an error. Get the severity, the likely cause and a fix.</p>

        <figure className="preview-card">
          <pre className="preview-log">
            {`ERROR [order-service] Failed to process checkout
TypeError: Cannot read properties of undefined (reading 'price')
    at calculateTotal (cart.service.ts:87:34)`}
          </pre>
          <figcaption className="preview-analysis">
            <span className="preview-severity">High</span>
            <p>
              <strong>Likely cause:</strong> a cart item arrives without its product data, so its price
              is read from <code>undefined</code>.
            </p>
            <p>
              <strong>Suggested fix:</strong> check the product exists before reading <code>price</code>,
              and fail the checkout with a clear message when it doesn't.
            </p>
          </figcaption>
        </figure>
      </section>

      <main className="auth-main">{children}</main>
    </div>
  );
}
