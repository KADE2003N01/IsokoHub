# Image storage (ImageKit)

IsokoHub accepts image uploads through its existing authenticated API routes. The API checks the uploaded bytes with the existing JPG, PNG and WebP signature validation, then sends approved images to ImageKit using the server-side authenticated upload API. The private key is never sent to Vue. Uploads are grouped under `/isokohub/` (`profiles`, `shops/<vendor id>`, `products/<vendor id>`, `reviews`, and `banners`).

## Environment

Create an ImageKit account and copy its public key, private key, and URL endpoint from its developer/API settings. Add these names to `server/.env` for local development, or to the backend service's environment settings on Render:

```dotenv
IMAGEKIT_PUBLIC_KEY=
IMAGEKIT_PRIVATE_KEY=
IMAGEKIT_URL_ENDPOINT=
```

Keep all three values on the API server. Do not use `VITE_` prefixes. The `.env.example` intentionally has empty values. Local development keeps its current disk-upload behavior when ImageKit is not configured; production refuses new image uploads with `IMAGEKIT_NOT_CONFIGURED` until all three values are set. Existing `/uploads/...`, bundled, and external HTTPS image references remain readable and are not migrated or removed.

## Persistence and ownership

The existing URL fields remain the display source. Additive nullable columns store the ImageKit file ID and provider for account avatars, shop logo/cover, products, collection covers, and review photos. Website page media and replaceable site images already live in `PlatformSetting` JSON; their records now also keep ImageKit file IDs while continuing to read the former local URL strings.

Replacement and removal first update the owning record, then delete the old ImageKit asset by its stored file ID. The existing route authorization remains responsible for ownership (self profile, current business, or platform website/collection permission). Legacy local files are not migrated or automatically deleted. Website video uploads remain on the existing local upload path; ImageKit persistence currently applies to their image covers and all newly uploaded photos.

## Database rollout

The migration `k_imagekit_storage` only adds nullable metadata columns and leaves all current records unchanged. Apply it through the project's normal reviewed migration workflow after setting the environment variables. No production database or Render service was changed as part of this implementation.

## Troubleshooting

- `IMAGEKIT_NOT_CONFIGURED`: set all three variables on the backend and restart it. Error responses name missing variable keys only, never values.
- `IMAGEKIT_UPLOAD_FAILED` / `IMAGEKIT_DELETE_FAILED`: verify the ImageKit private key is active and has file upload/delete access; inspect server logs and ImageKit's dashboard.
- Images hosted before this integration continue using their old URLs. A missing legacy `/uploads/` file must be restored or manually migrated; this code does not guess or rewrite old references.
