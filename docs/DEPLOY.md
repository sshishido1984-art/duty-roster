# URLで開けるようにする（GitHub Pages）

このアプリはサーバー処理のない静的なWebページなので、GitHub Pages でそのまま公開できます。

## 公開されるもの・されないもの

| 公開される | 公開されない |
|---|---|
| アプリのプログラム（HTML・CSS・JavaScript）とドキュメント、コミット履歴 | 入力した職員名・条件・当直表などのデータ（各自のブラウザ内にだけ保存され、GitHub には送られません） |

URL を知っていれば誰でもアプリを開けますが、開いた人のブラウザには、その人が入力したデータしかありません。

## 手順（最初の1回だけ）

1. GitHub でリポジトリ `duty-roster` を開く
2. **Settings → General** の一番下「Danger Zone」→ **Change repository visibility** → **Public** にする
3. **Settings → Pages** を開き、「Build and deployment」で
   - Source: **Deploy from a branch**
   - Branch: **main** ／ フォルダ: **/ (root)** → **Save**
4. 1〜2分待ってから、次の URL を開く
   `https://sshishido1984-art.github.io/duty-roster/`
5. （任意）**Settings → General → Default branch** を `main` に変更する

## 更新のしかた

`main` ブランチに変更を反映すると、1〜2分で URL の中身も新しくなります。

- ブラウザに保存されたデータは、更新しても消えません（同じ URL・同じブラウザで開く限り）。
- 念のため、大きな更新の前には「データ管理」→「JSONファイルに保存」でバックアップを取ってください。

## 注意

- **データは端末・ブラウザごと**です。別のPCや別のブラウザで開くと、データは空の状態です。移すときは JSON ファイルの保存・読み込みを使います。
- **院内ネットワークから `github.io` を開けるかは施設によって異なります**。開けない場合は情報システム部門に確認してください。院内PCでの利用は、所属施設の情報セキュリティ規程に従ってください。
- 患者情報は入力しないでください。
