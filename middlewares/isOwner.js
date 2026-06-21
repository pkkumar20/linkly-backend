const user = require("../models/user");
const contact = require("../models/contact");
const checkisOwner = async (req, res, next) => {
  try {
    const reqUser = await user.findOne({ fireBaseId: req.user.uid });

    const groupId = req.body.groupId;
    if (!groupId) {
      return res.status(400).json({
        sucess: false,
        message: "please probide id",
      });
    }
    const group = await contact.findById(groupId);
    if (!group) {
      return res.status(404).json({
        sucess: false,
        message: "Group not found",
      });
    }

    const isOwner = group.owner.toString() === reqUser._id.toString();

    if (isOwner === true) {
      return next();
    } else {
      return res.status(400).json({
        sucess: false,
        message: "Only owner can do it ",
      });
    }
  } catch (error) {
    console.log(error);
    return res.status(400).json({
      sucess: false,
      error,
    });
  }
};
module.exports = checkisOwner;
