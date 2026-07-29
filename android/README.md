# android/

Not built yet — Build Order step 9 (BLUEPRINT.md), and explicitly last:
"Do not start the .apk wrapper before the web version is fully working
end-to-end." The Capacitor.js project + native Kotlin torch bridge lives
here once steps 1-8 are solid. Its only job is bypassing the browser's
torch-toggle throttle for a faster raw strobe rate — there's nothing to
speed up until the core protocol (this repo's `src/`) is reliable.
