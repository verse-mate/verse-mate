import { describe, expect, it } from "bun:test";
import { ADMIN_HOME, returnAddress, signInAddress } from "./return-address";

const ELSEWHERE = [
  "/",
  "/login",
  "/administrator",
  "//example.com",
  "/\\example.com",
  "https://example.com/admin",
  "javascript:alert(1)",
  "/admin/../login",
  "/admin/users/../../login",
  "/admin//example.com",
  "/admin/\t/example.com",
];

const encoded = (address: string) =>
  address.replace(
    /[^a-z]/g,
    (sign) => `%${sign.charCodeAt(0).toString(16).padStart(2, "0")}`,
  );

describe("the address a person returns to after signing in", () => {
  it("is the one they opened, with what came after the question mark", () => {
    for (const address of [
      "/admin",
      "/admin/users",
      "/admin/users?page=2",
      "/admin/moderation/0b9f3c1e-1f0e-4a52-9b0c-2f4f1f0f7a11?from=decided",
    ]) {
      expect(returnAddress(address)).toBe(address);
    }
  });

  it("is the admin's first one when there is none", () => {
    expect(returnAddress(null)).toBe(ADMIN_HOME);
    expect(returnAddress(undefined)).toBe(ADMIN_HOME);
    expect(returnAddress("")).toBe(ADMIN_HOME);
  });

  it("is the admin's first one when it points anywhere else", () => {
    for (const address of ELSEWHERE) {
      expect([address, returnAddress(address)]).toEqual([address, ADMIN_HOME]);
    }
  });

  it("is not fooled by an address written in percent codes", () => {
    for (const address of ELSEWHERE) {
      const once = encoded(address);
      const twice = encoded(once);
      expect([once, returnAddress(once)]).toEqual([once, ADMIN_HOME]);
      expect([twice, returnAddress(twice)]).toEqual([twice, ADMIN_HOME]);
    }
    expect(returnAddress("/admin/%2e%2e/login")).toBe(ADMIN_HOME);
    expect(returnAddress("/admin/..%2flogin")).toBe(ADMIN_HOME);
    expect(returnAddress("/admin/%252e%252e/login")).toBe(ADMIN_HOME);
  });

  it("drops what the framework adds to an address", () => {
    expect(returnAddress("/admin/users?_rsc=1abc")).toBe("/admin/users");
    expect(returnAddress("/admin/users?page=2&_rsc=1abc")).toBe(
      "/admin/users?page=2",
    );
  });
});

describe("the sign-in address", () => {
  it("carries the address to return to", () => {
    expect(signInAddress("/admin/users?page=2")).toBe(
      "/login?next=%2Fadmin%2Fusers%3Fpage%3D2",
    );
  });

  it("carries nothing when the person returns to the first one anyway", () => {
    expect(signInAddress("/admin")).toBe("/login");
    expect(signInAddress("/")).toBe("/login");
    expect(signInAddress("https://example.com/admin")).toBe("/login");
  });
});
