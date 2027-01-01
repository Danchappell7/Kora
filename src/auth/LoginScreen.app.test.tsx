/* The first page of the phone app, for somebody new and for somebody who's back. */
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ToastProvider } from "../components/Toast";
import { AuthProvider } from "./AuthProvider";
import { LoginScreen } from "./LoginScreen";

const w = window as { Capacitor?: unknown };
const open = () => render(<ToastProvider><AuthProvider><LoginScreen /></AuthProvider></ToastProvider>);
afterEach(() => { delete w.Capacitor; localStorage.clear(); });

describe("the sign-in page", () => {
  it("in the app says “Welcome back” only where somebody has been in on this phone", () => {
    w.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" };
    const { unmount } = open(); expect(screen.queryByText("Welcome back")).toBeNull(); expect(screen.getByRole("main", { name: "Kanbo" })).toBeInTheDocument(); expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument(); unmount();
    localStorage.setItem("kanbo-been-in", "1"); open(); expect(screen.getByText("Welcome back")).toBeInTheDocument();
  });
  it("on the website it's as it was", () => { open(); expect(screen.getByText("Welcome back")).toBeInTheDocument(); });
});
