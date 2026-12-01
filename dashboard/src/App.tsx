// Root component: sets up React Query, the session, toasts and routing, and shows the sign-in page
// until a user is signed in.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { BrowserRouter } from "react-router-dom";
import { ApiError } from "./api/client";
import { SessionProvider } from "./auth/SessionProvider";
import { useSession } from "./auth/session";
import { Loading } from "./components/States";
import { ToastProvider } from "./components/Toast";
import { SignIn } from "./pages/SignIn";
import { AppRoutes } from "./routes";

function makeClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        // Retry network and 5xx errors up to twice, but never 4xx: those will not fix themselves.
        retry: (count, error) => !(error instanceof ApiError && error.status >= 400 && error.status < 500) && count < 2,
      },
    },
  });
}

/** Renders the app only for a signed-in user whose /me profile has loaded. */
function Gate() {
  const session = useSession();
  if (session.status === "loading") return <Loading label="Signing in" />;
  if (session.status !== "signedIn" || !session.me) return <SignIn />;
  return <AppRoutes />;
}

export function App() {
  const [client] = useState(makeClient);
  return (
    <QueryClientProvider client={client}>
      <SessionProvider>
        <ToastProvider>
          <BrowserRouter>
            <Gate />
          </BrowserRouter>
        </ToastProvider>
      </SessionProvider>
    </QueryClientProvider>
  );
}

