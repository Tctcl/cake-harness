---
title: Install the desktop app
description: Download Cake for Windows, macOS or Linux and connect it to your server.
---

You can use Cake in a browser too. The desktop app adds a tray icon, a Pause All switch that is always there, and an easy way to let agents work on this computer.

## Download

Get the file for your system from the [download section](/#download).

- **Windows:** `Cake.Setup.0.1.0.exe`
- **macOS:** `Cake-0.1.0-arm64.dmg`, only for Macs with an Apple chip
- **Linux:** `Cake-0.1.0.AppImage`

## Install

The alpha isn't signed yet, so your system warns you about it. That is expected for a file from our GitHub page. Don't go past the warning for a copy from anywhere else.

**Windows.** Start the file. If a blue window says that Windows protected your PC, choose **More info**, then **Run anyway**.

**macOS.** Open the file and drag Cake to Applications. When macOS refuses to open it, go to **System Settings**, **Privacy & Security**, scroll down and choose **Open Anyway**.

**Linux.** Make the file executable, then start it:

```bash
chmod +x Cake-0.1.0.AppImage
./Cake-0.1.0.AppImage
```

## Connect it to your server

The first time, Cake asks for the address of your server. Enter the same address you use in the browser, for example `https://cake.example.com`, and sign in.

To use a different server later, click the tray icon with the right mouse button and choose **Switch Hub URL...**. "Hub" is Cake's word for the server.

## Good to know

- When you close the window, Cake keeps running in the tray. Choose **Quit** there to stop it.
- **Open at login** in the same menu starts Cake together with your computer.

Next: [Let agents work on this computer](/docs/connect-computer/)
