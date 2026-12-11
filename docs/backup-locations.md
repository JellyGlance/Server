# Backup locations

Every backup is first written to this server's backup folder. That copy is always kept, and the Backups page
shows the folder's path and free space under **Locations**. In the official image the folder is `BACKUP_DIR`
(`/app/backups`, a Docker volume; the sample `docker-compose.yml` maps it to `./backups` on the host).

Under **Settings → Backups → Locations** you can add any number of remote locations. Each finished backup is
copied to every enabled location, or only to the ones picked for a schedule or a manual backup. Each location
has its own retention (keep the newest N copies and/or copies newer than N days; 0 means no limit). Retention
only deletes files that JellyGlance copied there itself.

| Type | How it connects |
| --- | --- |
| WebDAV / HTTP PUT | HTTPS PUT with basic auth (Nextcloud, ownCloud, rclone serve webdav, …) |
| S3-compatible | Signed PUT (AWS, Backblaze B2, Wasabi, MinIO, Cloudflare R2, …) |
| SMB / CIFS | `smbclient` (Samba) with SMB3, NTLMv2 and signing; installed in the official image |
| FTP / FTPS | `basic-ftp`; plain, explicit TLS (AUTH TLS, port 21) or implicit TLS (port 990) |
| SFTP | `ssh2-sftp-client`; password or private key, optional pinned host key fingerprint |
| NFS / mounted folder | Plain file copy into a folder that is mounted into the container |

Passwords and private keys are stored encrypted with the same key as integration secrets and are never sent
back to the browser. **Test connection** writes and removes `jellyglance-connection-test.txt` so a wrong
address, share or password shows up straight away. For SFTP the test also shows the server's host key
fingerprint, which you can paste into the form to pin it.

## NFS

There is no well-maintained NFS client for Node, and mounting NFS from inside the container would need extra
privileges (`CAP_SYS_ADMIN`). So NFS is mounted by Docker (or the host) and JellyGlance writes into the mounted
folder. The location's test refuses a folder that is not a mount point, so an unmounted share can never fill
the container's own disk.

Option 1, a Docker NFS volume (no changes on the host):

```yaml
services:
  jellyglance:
    volumes:
      - nas-backups:/mnt/nas-backups

volumes:
  nas-backups:
    driver: local
    driver_opts:
      type: nfs
      o: "addr=192.168.1.20,nfsvers=4.1,rw,soft,timeo=150"
      device: ":/export/backups/jellyglance"
```

Option 2, mount on the host and bind it in:

```sh
sudo mount -t nfs4 192.168.1.20:/export/backups/jellyglance /mnt/nas-backups
# or in /etc/fstab:
# 192.168.1.20:/export/backups/jellyglance  /mnt/nas-backups  nfs4  rw,soft,timeo=150,_netdev  0 0
```

```yaml
    volumes:
      - /mnt/nas-backups:/mnt/nas-backups
```

Then add a location of type **NFS / mounted folder** with the path `/mnt/nas-backups`. The same works for any
other share the host can mount (SMB via `cifs`, a USB disk, …).

The export must be writable by the user the container runs as (root in the official image). With
`root_squash`, give the squashed user (usually `nobody`) write access to the export folder.

## SMB without smbclient

If you build your own image without `smbclient`, the SMB test says so. Mount the share instead (Docker volume
`type: cifs`, `o: "addr=nas,username=…,password=…,vers=3.0"`, `device: "//nas/backups"`) and add it as a
mounted folder.
