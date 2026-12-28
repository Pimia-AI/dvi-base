# Tu servidor desde cero

Eres el agente de un integrador. Tienes una versión del módulo registrada (pasos 1 a 5 de [la guía del agente](guia-del-agente.md)) y la persona tiene un servidor **vacío**, o todavía ninguno. Al terminar, el módulo responde en una dirección `https` suya. Las órdenes las ejecutas tú; la persona solo hace lo del paso 1.

**¿El servidor ya tiene algo en marcha?** No sigas esta guía: cambia el cortafuegos, la configuración de Docker y la del proxy. Mira antes qué hay y acuérdalo con la persona.

En las órdenes, sustituye:

| Dato | Ejemplo |
| --- | --- |
| `<ip>` | La IPv4 del servidor |
| `<proyecto>` | `tasks-pruebas`: la clave **del módulo** (no la de la vertical) y `-pruebas`. Minúsculas, números y guiones |
| `<dirección>` | `tareas-pruebas.tudominio.es`, sin `https://` |
| `<versión>` | `v1`: la etiqueta que instalas, la última registrada |
| `<imagen>` | `ghcr.io/<propietario>/<repositorio>:<versión>`, todo en minúsculas |

## 1. Lo que le pides a la persona

Pídeselo todo de una vez. Primero crea tú la clave de acceso, si no tienes ya una para este servidor:

```sh
ssh-keygen -t ed25519 -N '' -f ~/.ssh/pimia-servidor -C agente
cat ~/.ssh/pimia-servidor.pub     # la parte pública: esta sí se puede enseñar
```

1. **Un servidor**, en el proveedor que quiera:
   - Ubuntu 24.04 LTS;
   - procesador Intel, AMD o ARM: la imagen del módulo sale para los tres;
   - 2 procesadores, 4 GB de memoria y 40 GB de disco dan de sobra para empezar;
   - con IPv4 pública;
   - en «clave SSH», al crearlo, la clave pública de arriba.

   Que te diga la IP. ¿Quiere empezar gratis? Oracle tiene una capa gratuita que sirve para desarrollar: [Oracle Cloud, gratis](#oracle-cloud-gratis), con lo que cambia.
2. **Una dirección para el módulo.** En el proveedor de su dominio, un registro `A` con el nombre elegido y la IP del servidor. Si va a tener más módulos, mejor uno con asterisco (`*.modulos`), que vale para todos. Con Cloudflare, en «Solo DNS» (nube gris).

   Antes de pedírselo, mira si el dominio ya tiene un asterisco, con un nombre inventado: `dig +short A no-existe-$RANDOM.tudominio.es`. Si sale una IP, lo tiene y apunta a otro servidor. No se toca: el registro nuevo, con el nombre completo, manda sobre él. No preguntes todavía por `<dirección>`, ni la abras: tu máquina recordaría la IP equivocada durante una hora.
3. **Permiso para descargar la imagen**, que es privada. Es un token de GitHub de solo lectura:
   - que abra `https://github.com/settings/tokens/new?scopes=read:packages&description=servidor-pimia`, con la cuenta que ve el repositorio;
   - que compruebe que solo está marcado `read:packages`, ponga una caducidad de 90 días y pulse «Generate token»;
   - que **no lo pegue en el chat ni lo copie todavía**: que deje esa pestaña abierta, porque GitHub solo lo enseña una vez. Se lo pides en el paso 4, cuando lo vas a usar, y lo recoges tú del portapapeles. Si tu sesión no corre en su ordenador, dile que lo guarde con su gestor de contraseñas y acordad cómo te llega sin pasar por el chat.

   Tiene que ser un token clásico: el registro de GitHub no admite los otros. Si la organización usa SSO, hay que autorizarlo también allí.

## 2. Entra y comprueba que está vacío

En tu máquina, un fichero de `ssh` solo para este servidor. Así no le ofreces las demás claves del ordenador ni cambias la configuración de la persona:

```sh
cat > ~/.ssh/pimia-servidor.conf <<'EOF'
Host servidor
  HostName <ip>
  User root
  IdentityFile ~/.ssh/pimia-servidor
  IdentitiesOnly yes
  UserKnownHostsFile ~/.ssh/pimia-servidor.known_hosts
  StrictHostKeyChecking accept-new
EOF
ssh -F ~/.ssh/pimia-servidor.conf servidor
```

Si el proveedor da otro usuario (`ubuntu`, en Oracle y otros), entra primero con él (`ssh -F ~/.ssh/pimia-servidor.conf ubuntu@servidor`) y deja que `root` entre con la misma clave; después, entra ya como `root`:

```sh
sudo install -D -m 0600 -o root -g root ~/.ssh/authorized_keys /root/.ssh/authorized_keys
```

Todo lo demás se ejecuta como `root`, **en el servidor**, salvo donde dice «en tu máquina».

```sh
. /etc/os-release; echo "$PRETTY_NAME"; dpkg --print-architecture   # Ubuntu 24.04; amd64 o arm64
ss -ltnH | awk '{print $4}'                                         # solo el 22 y los internos (127.0.0.x)
command -v docker caddy nginx apache2                               # nada
```

Si hay algo en el 80 o el 443, o ya hay Docker, no está vacío. El `111` que trae Oracle no cuenta: su cortafuegos lo cierra.

## 3. Prepáralo

### Sistema y cortafuegos

```sh
export DEBIAN_FRONTEND=noninteractive
apt-get update && apt-get -y upgrade
apt-get -y install ca-certificates curl gnupg openssl unattended-upgrades
```

El cortafuegos, **antes de instalar Docker**. En Oracle Cloud **no** uses `ufw`: puede dejar el servidor sin arrancar. Usa [lo suyo](#oracle-cloud-gratis). En los demás:

```sh
apt-get -y install ufw
ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp   # el 22 primero: sin él te quedas fuera
ufw --force enable
```

Si el proveedor tiene además su propio cortafuegos, la persona abre ahí los puertos 22, 80 y 443.

Cierra la entrada con contraseña, ahora que entras con clave:

```sh
echo 'PasswordAuthentication no' > /etc/ssh/sshd_config.d/00-solo-clave.conf
sshd -t && systemctl reload ssh
```

Antes de cerrar esta sesión, comprueba desde otra que sigues entrando.

### Docker

```sh
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
cat > /etc/apt/sources.list.d/docker.sources <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
install -m 0755 -d /etc/docker
cat > /etc/docker/daemon.json <<'EOF'
{
  "default-address-pools": [{ "base": "10.200.0.0/16", "size": 24 }],
  "log-driver": "json-file",
  "log-opts": { "max-size": "20m", "max-file": "3" }
}
EOF
apt-get update && apt-get -y install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
docker compose version
```

`default-address-pools` va desde el principio por una razón: cada módulo usa dos redes y, con los rangos de fábrica, Docker se queda sin ellos a los quince módulos. Si la red privada del proveedor ya usa `10.200.x.x`, pon otro rango.

### El proxy con HTTPS

```sh
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
apt-get update && apt-get -y install caddy
install -m 0755 -d /etc/caddy/sites
echo 'import sites/*.caddy' > /etc/caddy/Caddyfile
```

Caddy pide y renueva solo los certificados. Cada módulo tendrá su fichero en `/etc/caddy/sites/`.

Si existe `/var/run/reboot-required`, reinicia ahora (`reboot`) y vuelve a entrar.

## 4. Descarga la imagen

Ahora sí: pide a la persona que copie el token en la pestaña de GitHub, que no copie nada más y que te avise. Pásalo del portapapeles al servidor **sin imprimirlo**. En tu máquina, que es la suya, según el sistema:

```sh
pbpaste | tr -d '\r\n' | ssh -F ~/.ssh/pimia-servidor.conf servidor 'docker login ghcr.io -u <usuario de GitHub> --password-stdin'
# Linux: wl-paste, o xclip -selection clipboard -o · Windows: powershell -c Get-Clipboard
```

Tiene que decir `Login Succeeded`. Queda guardado en `/root/.docker/config.json`, que solo lee `root`. Dile a la persona que copie cualquier otra cosa y cierre la pestaña. Si el token se perdió antes de llegar aquí, que lo borre en GitHub y cree otro.

Si ya lo tenía copiado antes de tiempo, haz este paso en cuanto tengas Docker, sin esperar a Caddy.

```sh
docker pull <imagen>
```

## 5. Instala el módulo

Hacen falta tres ficheros. En tu máquina, desde la carpeta del módulo, con `<dvi-base>` la ruta de tu clon:

```sh
git diff --stat <versión> -- deploy      # vacío: los ficheros son los de la versión que instalas
ssh -F ~/.ssh/pimia-servidor.conf servidor 'install -d -m 0755 /opt/<proyecto>'
scp -F ~/.ssh/pimia-servidor.conf deploy/compose.server.yaml servidor:/opt/<proyecto>/compose.yaml
scp -F ~/.ssh/pimia-servidor.conf deploy/install.sh <dvi-base>/packages/module/assets/postgres-init.sh servidor:/opt/<proyecto>/
```

En el servidor, el `.env`. Las contraseñas nacen ahí y no salen. `MODULE_PORT` es un puerto interno libre: `7101` para el primero, `7102` para el siguiente.

```sh
cd /opt/<proyecto>
chmod 0644 compose.yaml && chmod 0755 install.sh postgres-init.sh   # PostgreSQL tiene que poder leer postgres-init.sh
( umask 077
  { for name in DVI_POSTGRES_PASSWORD DVI_OWNER_PASSWORD DVI_RUNTIME_PASSWORD; do echo "$name=$(openssl rand -hex 32)"; done
    echo 'PIMIA_BASE_URL=https://{tenant}.taskai.work'
    echo 'PIMIA_TENANT_ID='
    echo 'PIMIA_HOST_ORIGINS=https://panel.taskai.work'
    echo 'MODULE_PORT=7101'; } > .env )
bash install.sh <imagen>
```

`{tenant}` va así, literal. `PIMIA_HOST_ORIGINS` es el panel donde se **ve** el módulo, `panel.taskai.work`. La persona entra por otro, `central.taskai.work`, que la lleva a este: no hay que añadirlo. No vuelvas a crear el `.env` después: la base de datos ya nació con esas contraseñas. Al final dice `Instalada <commit>`.

## 6. Ponle su dirección

Antes, comprueba que el nombre ya apunta al servidor. Pregunta a los servidores del dominio y a uno público, no solo a tu máquina, que puede recordar durante una hora la IP de antes:

```sh
dig +short NS <dominio>                       # los servidores del dominio: tudominio.es
dig +short A <dirección> @<uno de ellos>      # tiene que salir <ip>, y nada más
dig +short A <dirección> @1.1.1.1             # lo mismo
dig +short AAAA <dirección> @1.1.1.1          # vacío, salvo que sea la IPv6 de este servidor
```

Si todavía no sale, espera: pedir el certificado antes de tiempo falla, y tras varios fallos hay que esperar una hora. En el servidor:

```sh
cat > /etc/caddy/sites/<proyecto>.caddy <<'EOF'
<dirección> {
	encode zstd gzip
	request_body {
		max_size 1MB
	}
	reverse_proxy 127.0.0.1:7101
}
EOF
caddy validate --config /etc/caddy/Caddyfile && systemctl reload caddy
```

## 7. Compruébalo desde fuera

En tu máquina:

```sh
curl -fsS https://<dirección>/.well-known/pimia-module    # el dueño, la clave y el commit de tu versión
curl -fsS https://<dirección>/readyz
```

Si tu máquina recuerda aún la IP de antes, añade a las dos `--resolve <dirección>:443:<ip>`, y avisa a la persona: hasta que pase esa hora, su navegador puede abrir el servidor equivocado.

El `commit` tiene que ser el de la etiqueta que has instalado (`git rev-parse '<versión>^{commit}'`). Reinicia una vez el servidor (`reboot`) y repite las dos órdenes al cabo de un minuto: todo tiene que volver solo.

Sigue con el paso 6 de [la guía del agente](guia-del-agente.md): la persona pone `https://<dirección>` en el taller como dirección de pruebas y abre el módulo en su empresa de desarrollo.

## Después

- **Otra versión:** `docker pull <imagen>` con la etiqueta nueva y `bash /opt/<proyecto>/install.sh <imagen>`. Copia la base antes y vuelve sola a la anterior si la nueva no arranca.
- **Otro módulo, o la instalación de los clientes:** los pasos 5 a 7, con otra carpeta, otro puerto y otra dirección.
- **El token caduca.** El módulo sigue funcionando, pero no podrás descargar versiones nuevas: la persona crea otro (paso 1), repites el paso 4 y borra el viejo en GitHub.
- **Las copias.** `install.sh` guarda una en `/opt/<proyecto>/backups` cada vez que instala, en el mismo servidor. Antes de tener clientes, acuerda con la persona una copia diaria fuera de él: el proveedor suele ofrecerla.
- **Que se instalen solas.** Con [el ejecutor](ejecutor.md), las versiones que autorice la persona llegan a la instalación de pruebas sin que entres en el servidor. El módulo funciona igual sin él, pero el taller no sabe qué versión hay puesta y no puede darla por validada.

## Oracle Cloud, gratis

La [capa «Always Free»](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) da servidores ARM que no caducan, hasta 2 procesadores y 12 GB de memoria en total. Mira el límite en esa página antes de crear nada: cambia. Díselo claro a la persona:

- **Es para desarrollar y probar.** Oracle puede retirar un servidor gratuito que considere parado: durante 7 días, menos del 20 % de procesador, de red y de memoria, las tres a la vez. Para clientes que pagan, mejor uno de pago.
- **El alta suele pedir un móvil y una tarjeta**, que no se cobra mientras no pase a una cuenta de pago.
- **La región se elige al darse de alta** y los servidores gratuitos solo se crean en ella. A veces no queda sitio: mira [qué hacer entonces](#si-oracle-no-tiene-sitio).

**Lo que hace la persona**, en lugar del punto 1 del paso 1. Los nombres de la consola pueden variar.

Primero, la red. Si se crea dentro del formulario del servidor, Oracle no deja activar ahí la IP pública:

1. «Networking» → «Virtual cloud networks» → «Actions» → «Start VCN Wizard» → «Create VCN with Internet Connectivity». Un nombre, lo demás como viene, y «Create».
2. En la red creada, «Security» → «Default Security List for…» → «Security rules» → «Add Ingress Rules». Una regla para el puerto `80` y otra para el `443`: origen `0.0.0.0/0`, protocolo TCP, puerto de **destino** el que toque y «Stateless» sin marcar. La del `22` ya está.

Después, el servidor, con el formulario abierto **después** de crear la red:

1. «Compute» → «Instances» → «Create instance».
2. Imagen: «Canonical Ubuntu 24.04», no la «Minimal».
3. «Shape»: Ampere, `VM.Standard.A1.Flex`, con **1 OCPU y 2 GB**. Trae 6 GB: se cambia desplegando su fila con la flecha pequeña. Basta para un módulo y, al ser pequeño, es más difícil que parezca parado. Se puede ampliar después.
4. Red: la que acaba de crear, con su subred pública («public subnet-…») y «Automatically assign public IPv4 address» activado.
5. «Add SSH keys» → «Paste public key»: la clave pública del agente.
6. Lo demás, como viene, y «Create». La IP sale en «Details» → «Public IP address».

**Lo que cambia para ti:** se entra con el usuario `ubuntu` (paso 2), y el cortafuegos es el que ya trae la imagen. Tiene reglas que el servidor necesita para llegar a su propio disco, así que no las borres: añade las dos de la web delante de la que rechaza lo demás, y guárdalas antes de instalar Docker.

```sh
line=$(iptables -L INPUT -n --line-numbers | awk '$2 == "REJECT" { print $1; exit }')
for port in 443 80; do iptables -I INPUT ${line:-1} -p tcp -m state --state NEW --dport $port -j ACCEPT; done
netfilter-persistent save
iptables -L INPUT -n --line-numbers     # 22, 80 y 443 aceptados, por encima de REJECT
```

En la cadena `FORWARD` hay otra regla que rechaza. Tampoco la toques: Docker pone las suyas delante, también al reiniciar.

El resto de la guía es igual.

### Si Oracle no tiene sitio

Al crear el servidor sale «Out of capacity for shape VM.Standard.A1.Flex». No es un error de la persona. Puede durar minutos o días, y si se insiste muy seguido responde «Too many requests». Opciones, y elige ella:

- **Otra «Availability domain»**, si la región tiene más de una. Muchas solo tienen una.
- **Volver a probar más tarde.** La red y sus reglas ya quedan hechas.
- **Empezar con el crédito de prueba**, los primeros 30 días de la cuenta: «Shape» → AMD, `VM.Standard.E5.Flex`, con 1 OCPU y 2 GB. Gasta de ese crédito y no de la tarjeta, mientras no pase a una cuenta de pago. **Es temporal:** al acabar la prueba, Oracle lo retira con todo lo que tenga dentro. Apunta la fecha con la persona y, antes, instala el módulo en otro servidor.
- **Un servidor de pago** en el proveedor que quiera, con el paso 1 tal cual.

## Si algo falla

| Lo que ves | Qué pasa | Qué haces |
| --- | --- | --- |
| `Permission denied (publickey)` al entrar | La clave no se puso al crear el servidor | Que la persona la añada en el panel del proveedor, o que cree el servidor otra vez con ella |
| `denied` o `unauthorized` en `docker pull` | El token no tiene `read:packages`, ha caducado o es de una cuenta que no ve el repositorio. También sale si el nombre de la imagen está mal | Revisa el nombre; si está bien, otro token (paso 1) y otra vez el paso 4 |
| `manifest unknown` en `docker pull` | Esa etiqueta no se ha publicado | Mira en «Actions» que `dvi-image` acabó bien |
| `exec format error`, o `no matching manifest for linux/arm64` | El servidor es ARM y esa versión se sacó solo para Intel y AMD, con una plantilla anterior | Copia de la plantilla de dvi-base el `Dockerfile` y `.github/workflows/dvi-image.yml`, pon en `DVI_BASE_REF` un commit de dvi-base que ya los lleve y saca otra versión |
| `port is already allocated`, y `La versión no arranca` | Otro módulo usa ese `MODULE_PORT` | Cambia el puerto en el `.env` y en su fichero de Caddy, y repite `install.sh` |
| `No se pudo leer el historial de migraciones` | El `.env` se rehízo con la base ya creada: las contraseñas no son las suyas | Recupera el `.env` anterior. **Solo si no hay ningún dato que guardar**, empieza de cero, que borra la base: `cd /opt/<proyecto> && DVI_IMAGE=<imagen> docker compose -p <proyecto> down -v`, y repite `install.sh` |
| `502` en la dirección | El módulo no está en marcha, o el puerto de Caddy no es el del `.env` | `docker logs <proyecto>-module-1` |
| La dirección no responde, o el certificado no es válido | El nombre no apunta al servidor, o el 80 y el 443 están cerrados: en el servidor o en el proveedor (en Oracle, en los dos sitios) | `journalctl -u caddy -n 50` lo dice |
