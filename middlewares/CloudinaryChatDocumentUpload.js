
const cloudinary = require("cloudinary").v2;
const streamifier = require("streamifier");

const uploadChatImages = async (req, res, next) => {
    if (!req.files || req.files.length === 0) return next();

    try {
        const uploadPromises = req.files.map((file) => {
            return new Promise((resolve, reject) => {
                const stream = cloudinary.uploader.upload_stream(
                    {
                        folder: "linkly/chat",
                        public_id: file.originalname,
                        use_filename: true,
                        unique_filename: false,
                        resource_type: "auto",
                        type: 'upload'
                    },
                    (error, result) => {
                        if (result) resolve({ url: result.secure_url, name: file.originalname, size: file.size, cloudinaryPublicId: result.public_id });
                        else reject(error);
                    }
                );
                streamifier.createReadStream(file.buffer).pipe(stream);
            });
        });

        req.body.document = await Promise.all(uploadPromises);
        next();
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
};

module.exports = uploadChatImages;
