'use server';

import { NextResponse } from 'next/server';

/**
 * The options for setting a cookie.
 */
interface CookieOptions {
  /** The name of the cookie. */
  name: string;
  /** The value of the cookie. */
  value: string;
  /** The maximum age of the cookie in seconds. */
  maxAge: number;
  /** Whether the cookie is only accessible by the web server. */
  httpOnly: boolean;
  /** Whether the cookie should only be sent over a secure connection. */
  secure: boolean;
  /** The path for which the cookie is valid. */
  path: string;
}

/**
 * Sets a cookie on the given response object.
 *
 * @param {NextResponse} response The response object to set the cookie on.
 * @param {CookieOptions} options The options for the cookie.
 * @returns {NextResponse} The modified response object.
 */
export const setCookie = async (response: NextResponse, options: CookieOptions): Promise<NextResponse> => {
  response.cookies.set(options);
  return response;
};

/**
 * Deletes a cookie from the given response object.
 *
 * @param {NextResponse} response The response object to delete the cookie from.
 * @param {string} name The name of the cookie to delete.
 * @returns {NextResponse} The modified response object.
 */
export const deleteCookie = async (response: NextResponse, name: string): Promise<NextResponse> => {
  response.cookies.delete(name);
  return response;
};
