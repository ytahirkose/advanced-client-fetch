import type { Cookie, CookieOptions } from "../types";

/**
 * Cookie utilities
 */
// biome-ignore lint/complexity/noStaticOnlyClass: public API
export class CookieUtils {
  /**
   * Check if a cookie is expired
   */
  static isExpired(cookie: Cookie): boolean {
    if (cookie.expires) {
      return cookie.expires < new Date();
    }
    return false;
  }

  /**
   * Check if a cookie is secure
   */
  static isSecure(cookie: Cookie): boolean {
    return cookie.secure === true;
  }

  /**
   * Check if a cookie is HTTP-only
   */
  static isHttpOnly(cookie: Cookie): boolean {
    return cookie.httpOnly === true;
  }

  /**
   * Get cookie age in milliseconds
   */
  static getAge(cookie: Cookie): number | null {
    if (cookie.maxAge !== undefined) {
      return cookie.maxAge * 1000;
    }
    if (cookie.expires) {
      return cookie.expires.getTime() - Date.now();
    }
    return null;
  }

  /**
   * Create a simple cookie
   */
  static createSimple(name: string, value: string, options: CookieOptions = {}): Cookie {
    return {
      name,
      value,
      ...options
    };
  }

  /**
   * Create a session cookie (no expiration)
   */
  static createSession(name: string, value: string, options: CookieOptions = {}): Cookie {
    return {
      name,
      value,
      ...options
    };
  }

  /**
   * Create a persistent cookie with expiration
   */
  static createPersistent(
    name: string,
    value: string,
    maxAge: number,
    options: CookieOptions = {}
  ): Cookie {
    return {
      name,
      value,
      maxAge,
      ...options
    };
  }
}
