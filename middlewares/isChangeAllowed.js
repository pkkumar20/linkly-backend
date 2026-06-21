const user = require("../models/user");
const contact = require("../models/contact");
const isChangeAllowed = async (req, res, next) => {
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
    if (isOwner) {
      return next();
    } else {
      const isAdmin = group.admins.includes(reqUser._id);
      if (isAdmin) {
        const isChangeAllowed = group.permissions.editGroupInfo.includes(
          reqUser._id,
        );
        if (isChangeAllowed) {
          return next();
        } else {
          return res.status(400).json({
            sucess: false,
            message: "Change info permission is not allowed",
          });
        }
      } else {
        const isChangeAllowed =
          group.membersPermissions.changeChatInfo === true;

        if (isChangeAllowed) {
          return next();
        } else {
          return res.status(400).json({
            sucess: false,
            message: "Change info permission is not allowed",
          });
        }
      }
    }
  } catch (error) {
    console.log(error);
    return res.status(400).json({
      sucess: false,
      error,
    });
  }
};
module.exports = isChangeAllowed;
