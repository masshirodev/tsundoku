#!/bin/sh
# Builds the made-up extension and its repository into a folder (README.md).
# make.sh <folder>; needs ANDROID_HOME, a JDK, and the phone app compiled.
set -eu
out=${1:?make.sh <folder>}
here=$(cd "$(dirname "$0")" && pwd)
app=$(cd "$here/../.." && pwd)
sdk=${ANDROID_HOME:?ANDROID_HOME names the SDK}
tools=$(ls -d "$sdk"/build-tools/*/ | sort -V | tail -1)
android=$(ls -d "$sdk"/platforms/android-*/ | sort -V | tail -1)android.jar
api=$app/build/tmp/kotlin-classes/mobileDebug
[ -d "$api" ] || { echo "compile the phone app first: ./gradlew assembleMobileDebug" >&2; exit 1; }
jar() { find "${GRADLE_USER_HOME:-$HOME/.gradle}/caches/modules-2/files-2.1" -name "$1" | head -1; }
path=$android:$api
for j in 'okhttp-android-*.aar' 'okhttp-jvm-5*[0-9].jar' 'okhttp-5*[0-9].jar' 'okio-jvm-*[0-9].jar' 'rxjava-1*[0-9].jar' 'kotlin-stdlib-2*[0-9].jar'; do
	f=$(jar "$j")
	[ -n "$f" ] && path=$path:$f
done

mkdir -p "$out/repo/good/apk" "$out/build"
rm -rf "$out/build" && mkdir -p "$out/build/classes"
javac -nowarn -source 17 -target 17 -proc:none -cp "$path" -d "$out/build/classes" "$here/MadeUp.java"
find "$out/build/classes" -name '*.class' -print0 |
	xargs -0 "$tools/d8" --min-api 26 --lib "$android" --output "$out/build"
"$tools/aapt2" link -o "$out/build/unsigned.apk" -I "$android" --manifest "$here/AndroidManifest.xml" \
	--version-code "${MADE_UP_CODE:-1}" --version-name "1.4.${MADE_UP_CODE:-1}"
(cd "$out/build" && zip -q unsigned.apk classes.dex)
"$tools/zipalign" -f 4 "$out/build/unsigned.apk" "$out/build/aligned.apk"

key=$out/made-up.keystore
[ -f "$key" ] || keytool -genkeypair -keystore "$key" -storepass made-up -keypass made-up -alias made-up \
	-keyalg RSA -keysize 2048 -validity 10000 -dname 'CN=Made Up' 2>/dev/null
apk=$out/repo/good/apk/madeup.apk
"$tools/apksigner" sign --ks "$key" --ks-pass pass:made-up --v1-signing-enabled false --v2-signing-enabled true \
	--v3-signing-enabled false --out "$apk" "$out/build/aligned.apk"
rm -f "$apk.idsig"
print=$("$tools/apksigner" verify --print-certs "$apk" | sed -n 's/.*SHA-256 digest: //p' | head -1)

printf '{"meta":{"name":"Made Up Repo","signingKeyFingerprint":"%s"}}\n' "$print" > "$out/repo/good/repo.json"
cat > "$out/repo/good/index.min.json" <<J
[{"name":"Made Up","pkg":"eu.kanade.tachiyomi.extension.en.madeup","apk":"madeup.apk","lang":"en","code":${MADE_UP_CODE:-1},"version":"1.4.${MADE_UP_CODE:-1}","nsfw":0,"sources":[]}]
J
echo "$apk, signed by $print"
