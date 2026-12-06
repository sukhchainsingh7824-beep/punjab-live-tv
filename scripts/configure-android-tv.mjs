import fs from 'node:fs';

const manifestPath = 'android/app/src/main/AndroidManifest.xml';
let xml = fs.readFileSync(manifestPath, 'utf8');

if (!xml.includes('android.software.leanback')) {
  xml = xml.replace(
    '</manifest>',
    '  <uses-feature android:name="android.software.leanback" android:required="false" />\\n' +
    '  <uses-feature android:name="android.hardware.touchscreen" android:required="false" />\\n' +
    '</manifest>'
  );
}

if (!xml.includes('android.intent.category.LEANBACK_LAUNCHER')) {
  xml = xml.replace(
    /(<category android:name="android\\.intent\\.category\\.LAUNCHER"\\s*\\/>)/,
    '$1\\n                <category android:name="android.intent.category.LEANBACK_LAUNCHER" />'
  );
}

xml = xml.replace(
  /(<activity\\b[^>]*android:name="[^"]+"[^>]*)(>)/,
  (match, start, end) => {
    let updated = start;
    if (!updated.includes('android:screenOrientation=')) updated += ' android:screenOrientation="landscape"';
    if (!updated.includes('android:exported=')) updated += ' android:exported="true"';
    return updated + end;
  }
);

fs.writeFileSync(manifestPath, xml);
console.log('Android TV Leanback launcher and landscape settings applied.');
