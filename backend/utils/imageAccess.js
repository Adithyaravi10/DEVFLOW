/**
 * True only when an image can be used by the deployment environment:
 * it was built successfully and is either published to Docker Hub or exists in the local Docker Engine.
 */
function isImageDeployable(image, { localAvailable = false } = {}) {
  if (!image || image.build_status !== 'success') return false;
  return image.push_status === 'pushed' || Boolean(localAvailable);
}

module.exports = { isImageDeployable };
