#!/bin/bash
set -euo pipefail

credentials=(CSC_LINK CSC_KEY_PASSWORD APPLE_ID APPLE_APP_SPECIFIC_PASSWORD APPLE_TEAM_ID)
supplied=0
for name in "${credentials[@]}"; do
  [[ -z "${!name:-}" ]] || supplied=$((supplied + 1))
done

case "$supplied" in
  0)
    # electron-builder treats an empty CSC_LINK as a certificate path.
    unset "${credentials[@]}"
    npx electron-builder --mac dmg --publish never \
      --config.mac.identity=- --config.mac.hardenedRuntime=false --config.mac.notarize=false
    ;;
  "${#credentials[@]}")
    # Apple notarizes the outer DMG. Stapling changes its bytes, so skip the blockmap.
    npx electron-builder --mac dmg --publish never \
      --config.forceCodeSigning=true --config.mac.notarize=false \
      --config.dmg.sign=true --config.dmg.writeUpdateInfo=false
    ;;
  *)
    echo 'Configure all five Apple signing and notarization secrets, or leave all of them unset.' >&2
    exit 1
    ;;
esac

shopt -s nullglob
apps=(dist/mac*/'AnBridge.app')
images=(dist/*.dmg)
if [[ ${#apps[@]} -ne 1 || ${#images[@]} -ne 1 ]]; then
  echo 'Expected exactly one packaged AnBridge.app and one DMG.' >&2
  exit 1
fi

dmg=${images[0]}
codesign --verify --deep --strict --verbose=2 "${apps[0]}"

if [[ "$supplied" -ne 0 ]]; then
  codesign --verify --strict --verbose=2 "$dmg"
  receipt=$(mktemp)
  trap 'rm -f "$receipt"' EXIT
  if ! xcrun notarytool submit "$dmg" --apple-id "$APPLE_ID" \
    --password "$APPLE_APP_SPECIFIC_PASSWORD" --team-id "$APPLE_TEAM_ID" \
    --wait --timeout 45m --output-format json > "$receipt"; then
    cat "$receipt" >&2
    exit 1
  fi
  cat "$receipt"
  status=$(plutil -extract status raw -o - "$receipt")
  if [[ "$status" != Accepted ]]; then
    echo "Apple notarization did not pass: $status" >&2
    exit 1
  fi

  xcrun stapler staple "$dmg"
  xcrun stapler validate "$dmg"
  codesign --verify --strict --verbose=2 "$dmg"
  spctl --assess --type open --context context:primary-signature --verbose=4 "$dmg"
fi

hdiutil verify "$dmg"
