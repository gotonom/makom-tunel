# Windows endüstriyel bilgisayarda hizmet olarak kurulum

Servis çökerse veya bilgisayar yeniden başlarsa kendiliğinden açılması için NSSM (Non-Sucking Service Manager) kullanılır.

1. Node.js LTS kurun (nodejs.org). `C:\makom-tunel` klasörüne repoyu kopyalayın, `edge` klasöründe `npm install` çalıştırın.
2. NSSM'i resmi sitesinden (nssm.cc) indirip `C:\nssm\nssm.exe` olarak koyun.
3. Yönetici PowerShell'de:

```powershell
C:\nssm\nssm.exe install MakomEdge "C:\Program Files\nodejs\node.exe" "servis.js"
C:\nssm\nssm.exe set MakomEdge AppDirectory C:\makom-tunel\edge
C:\nssm\nssm.exe set MakomEdge Start SERVICE_AUTO_START
C:\nssm\nssm.exe set MakomEdge AppExit Default Restart
C:\nssm\nssm.exe set MakomEdge AppRestartDelay 5000
C:\nssm\nssm.exe set MakomEdge AppStdout C:\makom-tunel\edge\kayit\servis.out.log
C:\nssm\nssm.exe set MakomEdge AppStderr C:\makom-tunel\edge\kayit\servis.err.log
C:\nssm\nssm.exe set MakomEdge AppRotateFiles 1
C:\nssm\nssm.exe set MakomEdge AppRotateBytes 10485760
C:\nssm\nssm.exe start MakomEdge
```

4. Yazmayı açmak (yalnız PLC ekibi watchdog ve sınırları kurduktan sonra): `edge\ayarlar.json` içinde `"yazma": true`, sonra `nssm restart MakomEdge`.

Windows Güncelleme'nin bilgisayarı gece kendiliğinden yeniden başlatmasını kapatın ya da bakım saatine alın; hizmet açılışta kendiliğinden başlar.
