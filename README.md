# Bilancio Lite

App web (da aggiungere alla schermata Home del telefono) per vedere il **saldo** e l'**andamento**
di Bilancio Famiglia e aggiungere **entrate e uscite** dal telefono.

- Si apre con l'account Google e con il PIN dell'app del PC.
- I dati arrivano da Google Drive (`BF_lite.bfm`, cifrato con il PIN) e restano **solo in memoria**:
  sul telefono non viene salvato nulla.
- Le entrate e le uscite aggiunte tornano al PC come file cifrati `BF_dal_telefono_*.bfm`;
  finché il PC non le applica, il telefono le somma già al saldo ("in attesa del PC").

Componenti inclusi: libsodium.js (ISC, `lib/`).
