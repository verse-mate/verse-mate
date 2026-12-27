"use client";
import { whenAccessIsLost } from "backend-api";
import type { ReactNode } from "react";
import { createContext, useContext, useEffect } from "react";
import { signInAddressFromHere } from "../../auth/return-address";
import type { UserSession } from "../../hooks/session";
import { userSession } from "../../hooks/userSession";

const StaffContext = createContext<UserSession | null>(null);

export const useStaff = () => useContext(StaffContext);

const theGuardSendsThemToSignIn = () => {};

interface AdminGuardProps {
  children: ReactNode;
}

export const AdminGuard = ({ children }: AdminGuardProps) => {
  const { session, loading } = userSession();

  useEffect(() => {
    if (loading) return whenAccessIsLost(theGuardSendsThemToSignIn);
  }, [loading]);

  useEffect(() => {
    if (!loading && (!session || !session.is_admin)) {
      window.location.replace(signInAddressFromHere());
    }
  }, [session, loading]);

  if (loading) {
    return (
      <div
        style={{
          display: "flex",
          justifyContent: "center",
          alignItems: "center",
          height: "100vh",
        }}
      >
        Loading...
      </div>
    );
  }

  if (!session || !session.is_admin) {
    return (
      <div
        style={{
          display: "flex",
          justifyContent: "center",
          alignItems: "center",
          height: "100vh",
        }}
      >
        Unauthorized - Admin access required
      </div>
    );
  }

  return (
    <StaffContext.Provider value={session}>{children}</StaffContext.Provider>
  );
};
