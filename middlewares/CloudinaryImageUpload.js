const multer = require("multer");
const cloudinary = require("cloudinary").v2;
const streamifier = require("streamifier");
require("dotenv").config();
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});
const upload = multer();
const uploadImage = async (req, res, next) => {
  console.log(req.file !== undefined);
  console.log(req.file);

  if (req.file !== undefined) {
    try {
      const streamUpload = (req) => {
        return new Promise((resolve, reject) => {
          const stream = cloudinary.uploader.upload_stream(
            { folder: "linkly/avatar" },
            (error, result) => {
              if (result) resolve(result);
              else reject(error);
            }
          );
          streamifier.createReadStream(req.file.buffer).pipe(stream);
        });
      };

      const result = await streamUpload(req);
      req.body.image = {};
      req.body.image.url = result.secure_url;
      req.body.image.name = result.display_name;
      return next();
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  } else {
    return next();
  }
};
module.exports = uploadImage;
