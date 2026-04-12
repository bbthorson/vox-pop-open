# Track Spec: Implement Centralized Phone Auth for Embeds

## Overview
This track implements a centralized authentication flow for third-party embeds. Instead of handling OTP verification within the potentially restricted context of a third-party domain (CORS/Cookie issues), we will trigger a popup to our primary domain (`voxpop.phonicfactory.com`). This ensures secure session cookie placement and enables a "network effect" where a user is recognized across all Vox Pop embeds.

## Requirements

### 1. Centralized Login Page
- **Popup Mode**: Update the existing login page (`/login`) to support a query parameter (e.g., `?mode=popup`).
- **Post-Login Communication**: When in popup mode, the page should not redirect after successful authentication. Instead, it should:
    1. Send a `postMessage` to the `window.opener` signaling success and providing necessary user metadata (handle, UID).
    2. Close the window automatically.
- **Session Persistence**: Ensure the `__session` cookie is correctly set on our domain during this flow.

### 2. Embed Widget Integration
- **Auth Detection**: The widget should check if a session exists (e.g., via a quick fetch to `/api/auth/session`).
- **Trigger Popup**: If no session is found, clicking "Reply" should open the centralized login page in a popup window.
- **Message Listener**: The widget must listen for the `postMessage` from the popup to transition into the "Authenticated/Recording" state immediately upon success.

### 3. API & Security
- **CORS handling**: Ensure that the `postMessage` logic uses a strict target origin check for security.
- **Redirect Whitelist**: If using redirects instead of simple close, ensure the `redirect_uri` is validated.

## Technical Implementation Notes
- **Network Effect**: By setting the cookie on our domain, any other site embedding a Vox Pop widget will automatically recognize the user as logged in (via the session API call).
- **Fallback**: If popups are blocked, provide a clear "Click here to sign in" button that tries to open the popup again on user gesture.
