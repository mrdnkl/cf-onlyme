const USER_AGENT = "Cloudflare-Private-GitHub-Downloader";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method !== "GET") {
      return new Response("Method not allowed.", {
        status: 405,
        headers: { Allow: "GET" }
      });
    }

    // Optional worker access key. Prefer the Authorization or X-API-Key header;
    // the query parameter is supported for convenience.
    const authError = verifyApiKey(request, url, env);
    if (authError) return authError;

    if (url.pathname !== "/download") {
      return new Response("Not found.", { status: 404 });
    }

    if (!env.GH_OWNER || !env.GH_REPO || !env.GH_REF || !env.GH_TOKEN) {
      return new Response("Download configuration is incomplete.", {
        status: 500
      });
    }

    const filePath = url.searchParams.get("file");
    if (!isSafeRelativePath(filePath)) {
      return new Response("File not found.", { status: 404 });
    }

    const allowedPaths = getAllowedPaths(env.DOWNLOAD_PATHS);
    if (!allowedPaths.has(filePath)) {
      return new Response("File not found.", { status: 404 });
    }

    try {
      const githubResponse = await fetchPrivateGitHubFile(filePath, env);

      if (!githubResponse.ok) {
        // GitHub may return 404 both for a missing file and inaccessible content.
        const status = githubResponse.status === 404 ? 404 : 502;
        return new Response(
          status === 404 ? "File not found." : "Unable to download file.",
          { status }
        );
      }

      const filename = safeFilename(filePath.split("/").pop() || "download");
      const headers = new Headers({
        "Content-Type":
          githubResponse.headers.get("Content-Type") ||
          "application/octet-stream",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff"
      });

      // Stream the file through the Worker without buffering it in memory.
      return new Response(githubResponse.body, {
        status: 200,
        headers
      });
    } catch {
      return new Response("Unable to download file.", { status: 502 });
    }
  }
};

function verifyApiKey(request, url, env) {
  const validKeys = (env.API_KEY || "")
    .split(",")
    .map(key => key.trim())
    .filter(Boolean);

  // If API_KEY is unset or empty, authentication is disabled.
  if (validKeys.length === 0) return null;

  const authorization = request.headers.get("Authorization") || "";
  const bearerMatch = authorization.match(/^Bearer\s+(.+)$/i);

  const suppliedKey =
    request.headers.get("X-API-Key") ||
    bearerMatch?.[1] ||
    url.searchParams.get("key");

  if (!suppliedKey || !validKeys.includes(suppliedKey.trim())) {
    return new Response("Unauthorized.", {
      status: 401,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "WWW-Authenticate": "Bearer"
      }
    });
  }

  return null;
}

function getAllowedPaths(value) {
  return new Set(
    (value || "")
      .split(",")
      .map(path => path.trim())
      .filter(path => isSafeRelativePath(path))
  );
}

function isSafeRelativePath(path) {
  if (!path || path.startsWith("/") || path.includes("\\")) return false;

  const segments = path.split("/");
  return segments.every(
    segment => segment !== "" && segment !== "." && segment !== ".."
  );
}

function safeFilename(filename) {
  return filename
    .replace(/[\u0000-\u001f\u007f"\\]/g, "_")
    .slice(0, 180) || "download";
}

async function fetchPrivateGitHubFile(filePath, env) {
  const owner = env.GH_OWNER.trim();
  const repo = env.GH_REPO.trim();
  const ref = env.GH_REF.trim();

  const encodedPath = filePath
    .split("/")
    .map(segment => encodeURIComponent(segment))
    .join("/");

  const apiUrl = new URL(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`
  );
  apiUrl.searchParams.set("ref", ref);

  return fetch(apiUrl, {
    headers: {
      Accept: "application/vnd.github.raw",
      Authorization: `Bearer ${env.GH_TOKEN.trim()}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": USER_AGENT
    }
  });
}
