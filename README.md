# Cab4Sure Booking-app release export

This is a standalone Expo export of the mobile app from the Cab4Sure workspace.
The required shared API contracts and booking-proof code are included under
`vendor/`; no website, API server, Replit preview server, credentials, or
workspace lockfile is included.

## Android identity

- Application ID: `nl.cab4sure.booking`
- Version: `1.0.0`
- Initial Android version code: `1`
- Play Integrity Cloud project number: `996777708381`

Increase `android.versionCode` for each later Play upload.

## Runtime configuration

Set these public build variables in the external Expo/Launch build environment:

- `EXPO_PUBLIC_BOOKING_API_ENV=staging`
- `EXPO_PUBLIC_BOOKING_API_BASE_URL=https://<approved-staging-host>/api/booking/v1`

Do not put service-account JSON, signing files, or other credentials in this
repository. The Play Integrity service-account credential belongs on the API
server, not in the app bundle.

## Current test boundary

This export is for a signed internal Android test build. It does not by itself
enable live bookings. The app keeps booking submission disabled until the API
staging path and real-device Play Integrity checks are completed.
