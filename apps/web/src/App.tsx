import { useEffect, useState } from "react";
import { Listen } from "./pages/Listen";
import { Admin } from "./pages/Admin";

/** Two pages: the listener player at / and the operator console at /admin. */
export function App() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const onPop = () => setPath(location.pathname);
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);
  return path.startsWith("/admin") ? <Admin /> : <Listen />;
}

export function navigate(to: string) {
  history.pushState(null, "", to);
  dispatchEvent(new PopStateEvent("popstate"));
}
