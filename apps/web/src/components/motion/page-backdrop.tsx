/** The dotted canvas panel behind the top of every public page but the
    homepage (which draws its own), and behind the auth pages. */
export function PageBackdrop() {
  return <div aria-hidden="true" className="page-backdrop" />;
}
